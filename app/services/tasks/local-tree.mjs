import { statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { digest } from '../../core/patch.mjs';
import { git } from '../../integrations/git.mjs';
import { branchTree } from './branch-tree.mjs';

// 古い Git で --no-lazy-fetch を使えない場合も通常の取得にはフォールバックしない。
function local(root, args, input) {
  return git(
    root,
    [
      '--no-lazy-fetch',
      '--no-optional-locks',
      '--no-replace-objects',
      '-c',
      'protocol.allow=never',
      ...args,
    ],
    input,
  );
}

// Git には永続的な枝 ID がない。通常の追記では変わらない reflog のファイル識別情報を使う。
// ログがない、またはファイル形式でない場合は保存時の先端だけを確認できる。
function identity(path) {
  try {
    const { dev, ino, birthtimeNs } = statSync(path, { bigint: true });
    if (ino) return digest([dev, ino, birthtimeNs].join('/'));
  } catch {
    // 未作成・アクセス不能なら連続性の根拠にしない。
  }
  return null;
}

export function localState(project, planId, repo) {
  const root = repo.root;
  const worktree = digest(JSON.stringify([identity(root), identity(dirname(repo.dir))]));
  const plan = project.plans?.find((p) => p.id === planId);
  const tasks = plan ? (project.tasks ?? []).filter((t) => t.planId === planId) : [];
  const links = (project.localBranchLinks ?? []).filter(
    (l) => l.gitRoot === root && l.planId === planId && tasks.some((t) => t.id === l.taskId),
  );
  const revision = digest(JSON.stringify([project.id, root, worktree, planId, plan, tasks, links]));
  return { project, plan, tasks, links, revision, worktree };
}

function continuity(root, link, branch, worktree) {
  if (!branch) return 'missing';
  if (!link.sha || link.worktree !== worktree || branch.generation !== link.generation)
    return 'uncertain';
  if (branch.sha === link.sha) return branch.generation ? 'active' : 'snapshot';
  if (branch.generation && /^[a-f0-9]{40}([a-f0-9]{24})?$/.test(link.sha)) {
    try {
      local(root, ['merge-base', '--is-ancestor', link.sha, branch.sha]);
      return 'active';
    } catch {
      // 非直系、浅い履歴、不足オブジェクトのいずれも再確認する。
    }
  }
  return 'uncertain';
}

export function describeLink(link, branch, { revision, worktree }, selectionRevision) {
  const { taskId, ref, sha: savedSha } = link;
  const state = continuity(link.gitRoot, link, branch, worktree);
  const token = digest(JSON.stringify([revision, selectionRevision, link, branch, state]));
  return { taskId, ref, savedSha, state, token, sha: branch?.sha ?? null };
}

export function describeLinks(state, refs, selectionRevision) {
  const byRef = new Map(refs.branches.map((b) => [b.ref, b]));
  return state.links.map((link) =>
    describeLink(link, byRef.get(link.ref), state, selectionRevision),
  );
}

export function tips(root) {
  try {
    const common = local(root, ['rev-parse', '--path-format=absolute', '--git-common-dir']).replace(
      /\r?\n$/,
      '',
    );
    const rows = local(root, [
      'for-each-ref',
      '--sort=refname',
      '--format=%(refname)%00%(objectname)%00%(symref)%00%(upstream)',
      'refs/heads/',
      'refs/remotes/',
    ]);
    const branches = [];
    const remoteHeads = {};
    for (const line of rows.split('\n').filter(Boolean)) {
      const [ref, sha, symbolic, upstream] = line.split('\0');
      if (symbolic) {
        const remote = /^refs\/remotes\/(.+)\/HEAD$/.exec(ref)?.[1];
        if (remote) remoteHeads[remote] = symbolic;
        continue;
      }
      if (ref.includes('\ufffd')) throw new Error('invalid ref');
      branches.push({ ref, sha, upstream, generation: identity(join(common, 'logs', ref)) });
    }
    let current = null;
    try {
      current = local(root, ['symbolic-ref', '-q', 'HEAD']).trimEnd();
    } catch (error) {
      if (error.cause?.status !== 1) throw error;
    }
    const head = current
      ? (branches.find((b) => b.ref === current)?.sha ?? null)
      : local(root, ['rev-parse', '--verify', 'HEAD']).trim();
    return { branches, current, head, remoteHeads };
  } catch (cause) {
    throw new Error(
      'Git の枝を読み取れません。Git の --no-lazy-fetch 対応と作業ツリーを確認してください。',
      {
        cause,
      },
    );
  }
}

export function history(root, { branches, head }, limit = 10000) {
  const ids = new Set(branches.map((b) => b.sha));
  if (head) ids.add(head);
  if (!ids.size) return { commits: [], limit };
  try {
    const shallow = local(root, ['rev-parse', '--is-shallow-repository']).trim() === 'true';
    const lines = local(
      root,
      [
        'log',
        '--no-show-signature',
        '--no-notes',
        '--no-patch',
        '--format=%H%x00%P%x00%cI%x00%s',
        '--max-count=' + (limit + 1),
        '--stdin',
      ],
      [...ids].join('\n') + '\n',
    )
      .trimEnd()
      .split('\n');
    const commits = lines.slice(0, limit).map((line) => {
      const [sha, parents, date, subject] = line.split('\0');
      return {
        sha,
        parents: parents.split(' ').filter(Boolean),
        date,
        subject: subject.slice(0, 180),
      };
    });
    return { commits, limit, shallow, truncated: lines.length > limit };
  } catch {
    return { commits: [], limit, unavailable: true };
  }
}

const heads = 'refs/heads/';
const remotes = 'refs/remotes/';

// ローカルとリモートごとに分けて推定する。同名の追跡ブランチを親子や分岐元の候補にしないため。
export function localTrees({ branches, current, head, remoteHeads }, { commits, shallow }) {
  const byRef = new Map(branches.map((b) => [b.ref, b]));
  const group = (rows, trunk) =>
    branchTree({ branches: rows, commits, trunk, incomplete: shallow });
  // head は <remote>/HEAD が示す名前。その枝がなければ名前から選び、確かでないことを残す。
  const pick = (prefix, head) => {
    const name = [head, 'main', 'master'].find((n) => n && byRef.has(prefix + n));
    return (
      name && {
        ...byRef.get(prefix + name),
        ...(name !== head && { assumed: { head: head ?? null } }),
      }
    );
  };

  // 既定ブランチは origin/HEAD、唯一の <remote>/HEAD、main、master の順に決める。
  const known = Object.keys(remoteHeads);
  const remote = known.includes('origin') ? 'origin' : known.length === 1 ? known[0] : null;
  const named = remote && remoteHeads[remote].slice((remotes + remote + '/').length);
  const base = pick(heads, named);
  const upstream = base && byRef.get(base.upstream);
  const name = base?.ref.slice(heads.length);
  const extra = upstream?.ref.startsWith(remotes) &&
    upstream.ref.endsWith('/' + name) && {
      name: upstream.ref.slice(remotes.length),
      sha: upstream.sha,
    };
  const local = branches
    .filter((b) => b.ref.startsWith(heads))
    .map((b) => ({ id: b.ref, name: b.ref.slice(heads.length), sha: b.sha }));
  if (!current) local.push({ id: 'HEAD', name: '(HEAD 分離)', sha: head, detached: true });
  else if (!byRef.has(current))
    local.push({ id: current, name: current.slice(heads.length), sha: null });

  const byRemote = new Map();
  for (const { ref, sha } of branches) {
    if (!ref.startsWith(remotes)) continue;
    const full = ref.slice(remotes.length);
    const owner =
      known.filter((r) => full.startsWith(r + '/')).sort((a, b) => b.length - a.length)[0] ??
      full.split('/', 1)[0];
    if (!byRemote.has(owner)) byRemote.set(owner, []);
    byRemote.get(owner).push({ id: ref, name: full, sha });
  }
  return {
    local: group(local, base && { id: base.ref, extra, assumed: base.assumed }),
    remote: [...byRemote].flatMap(([owner, rows]) => {
      const prefix = remotes + owner + '/';
      const trunk = pick(prefix, remoteHeads[owner]?.slice(prefix.length));
      return group(rows, trunk && { id: trunk.ref, assumed: trunk.assumed });
    }),
  };
}
