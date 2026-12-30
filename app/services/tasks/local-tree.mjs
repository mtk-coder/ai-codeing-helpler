import { statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { digest } from '../../core/patch.mjs';
import { git } from '../../integrations/git.mjs';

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
      '--format=%(refname)%00%(objectname)%00%(symref)',
      'refs/heads/',
      'refs/remotes/',
    ]);
    const branches = [];
    for (const line of rows.split('\n').filter(Boolean)) {
      const [ref, sha, symbolic] = line.split('\0');
      if (symbolic) continue;
      if (ref.includes('\ufffd')) throw new Error('invalid ref');
      branches.push({ ref, sha, generation: identity(join(common, 'logs', ref)) });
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
    return { branches, current, head };
  } catch (cause) {
    throw new Error(
      'Git の枝を読み取れません。Git の --no-lazy-fetch 対応と作業ツリーを確認してください。',
      {
        cause,
      },
    );
  }
}

export function history(root, { branches, head }) {
  const ids = new Set(branches.map((b) => b.sha));
  if (head) ids.add(head);
  const limit = 200;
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
        '--topo-order',
        '--format=%H%x00%P%x00%s',
        '--max-count=' + (limit + 1),
        '--stdin',
      ],
      [...ids].join('\n') + '\n',
    )
      .trimEnd()
      .split('\n');
    const commits = lines.slice(0, limit).map((line) => {
      const [sha, parents, subject] = line.split('\0');
      return { sha, parents: parents.split(' ').filter(Boolean), subject: subject.slice(0, 180) };
    });
    return { commits, limit, shallow, truncated: lines.length > limit };
  } catch {
    return { commits: [], limit, unavailable: true };
  }
}
