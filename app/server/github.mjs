import { randomUUID } from 'node:crypto';
import { git, gitRoot } from '../integrations/git.mjs';
import { readProjects, updateProjects } from '../storage/projects.mjs';
import {
  device,
  reader,
  repositories,
  details,
  history,
  historyFailure,
  historyRepository,
  expired,
  reason,
  GitHubError,
} from '../integrations/github.mjs';
import { branchTree } from '../services/tasks/branch-tree.mjs';

// 配布元が同一 GitHub App の公開情報だけを設定する。秘密情報は禁止。
const distribution = {
  clientId: 'Iv23liRiW992CWPXvuCm',
  slug: 'ai-coding-helper-by-mtk-coder',
};

function githubApp(override, { clientId, slug } = distribution) {
  if (override?.trim()) return { clientId: override.trim() };
  if (!clientId.trim() || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) return {};
  return { clientId: clientId.trim(), slug };
}

const sessions = new WeakMap();
function reset(session) {
  clearTimeout(sessions.get(session)?.timer);
  const state = { version: randomUUID() };
  sessions.set(session, state);
  return state;
}

function deadline(session, state, seconds) {
  clearTimeout(state.timer);
  state.until = Date.now() + seconds * 1000;
  state.timer = setTimeout(() => {
    if (sessions.get(session) === state) reset(session);
  }, seconds * 1000);
  state.timer.unref();
}

function current(session) {
  const state = sessions.get(session);
  if (!state)
    session.once?.('close', () => {
      clearTimeout(sessions.get(session)?.timer);
      sessions.delete(session);
    });
  if (!state || Date.now() >= state.until) return reset(session);
  return state;
}

function remotes(project) {
  try {
    const dir = project.directory;
    if (gitRoot(dir) !== dir) return [];
    const lines = git(dir, [
      'config',
      '--local',
      '--no-includes',
      '--null',
      '--get-regexp',
      '^remote\\..+\\.url$',
    ]);
    return [...new Set(lines.split('\0').map((entry) => {
      const url = entry.slice(entry.indexOf('\n') + 1);
      const match =
        /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([a-z0-9-]+\/[a-z0-9_.-]+?)(?:\.git)?\/?$/i.exec(
          url,
        );
      return match?.[1].toLowerCase();
    }).filter(Boolean))];
  } catch {
    return [];
  }
}

function matchesRemote(remote, { id, name }) {
  // 改名前の clone は許可一覧で同一 ID と移行先の両方を確認した場合だけ扱う。
  if (remote === 'mtk-coder/ai-codeing-helpler')
    return id === 1512866348 && name.toLowerCase() === 'mtk-coder/waterfall-dev-assistant';
  return remote === name.toLowerCase();
}

function matches(project, repo) {
  return remotes(project).some((remote) => matchesRemote(remote, repo));
}

function projects(c, repo, body) {
  if (body.action === 'link') {
    if (body.confirmed !== true) throw new GitHubError('確認が必要です。');
    updateProjects(c, (db) => {
      const project = db.projects.find((p) => p.id === body.projectId);
      if (!project || !matches(project, repo))
        throw new GitHubError('一致候補を再確認してください。');
      project.githubRepositoryId = repo.id;
      project.githubLinkVersion = randomUUID();
    });
  }
  return readProjects(c)
    .projects.filter((p) => matches(p, repo))
    .map((p) => {
      const item = { id: p.id, name: p.name, linked: p.githubRepositoryId === repo.id };
      if (item.linked) {
        const tasks = p.tasks ?? [];
        item.total = tasks.length;
        item.done = tasks.filter((t) => t.status === 'done').length;
      }
      return item;
    });
}

// セッション内で実際に表示した未解決 Issue だけを編集対象にする。
function issueBoard(c, state, detail) {
  if (!detail.issues.rows) return;
  const db = readProjects(c);
  const project = db.projects.find((p) => p.id === db.activeProjectId);
  if (!project) return;
  const boardId = randomUUID();
  const repositoryId = detail.id;
  const numbers = new Set(detail.issues.rows.map((r) => r.number));
  const boards = (state.boards ??= new Map());
  if (boards.size >= 32) boards.delete(boards.keys().next().value);
  boards.set(boardId, {
    projectId: project.id,
    selectionRevision: db.selectionRevision,
    repositoryId,
    numbers,
  });
  const progress = {};
  for (const number of numbers) {
    const saved = project.githubIssueProgress?.[repositoryId]?.[number];
    if (saved) progress[number] = saved;
  }
  return { boardId, projectName: project.name, progress };
}

function moveIssue(c, state, { boardId, number, status, revision }) {
  const board = state.boards?.get(boardId);
  if (
    !board ||
    !board.numbers.has(number) ||
    number <= 0 ||
    !['pending', 'in_progress', 'done'].includes(status)
  )
    throw new GitHubError('進捗の対象を再取得してください。');
  return updateProjects(c, (db) => {
    const project = db.projects.find((p) => p.id === board.projectId);
    if (
      !project ||
      db.activeProjectId !== project.id ||
      db.selectionRevision !== board.selectionRevision
    )
      throw new GitHubError('案件が変わりました。再取得してください。');
    const progress = (project.githubIssueProgress ??= {});
    const issues = (progress[board.repositoryId] ??= {});
    if ((issues[number]?.revision ?? null) !== revision)
      throw new GitHubError('別の操作で進捗が変更されました。更新して確認してください。');
    return (issues[number] = { status, revision: randomUUID() });
  });
}

function selected(c, projectId) {
  const db = readProjects(c);
  if (!projectId || db.activeProjectId !== projectId) return;
  const project = db.projects.find((p) => p.id === projectId);
  return { project, selectionRevision: db.selectionRevision };
}

async function projectHistory(c, query, session, state, fetcher) {
  const projectId = query.get('projectId');
  if (!projectId || query.size !== 1) return { status: 'stale' };
  if (!state.token) return { status: 'disconnected' };
  try {
    const initial = selected(c, projectId);
    if (!initial) return { status: 'stale' };
    const { project, selectionRevision } = initial;
    const { githubRepositoryId: repositoryId, githubLinkVersion = null } = project;
    if (!Number.isSafeInteger(repositoryId) || repositoryId <= 0) return { status: 'unlinked' };
    const check = () => {
      const now = selected(c, projectId);
      if (
        current(session) !== state ||
        now?.selectionRevision !== selectionRevision ||
        now.project.directory !== project.directory ||
        now.project.githubRepositoryId !== repositoryId ||
        (now.project.githubLinkVersion ?? null) !== githubLinkVersion
      )
        throw new GitHubError(expired);
    };
    // 事前・事後の許可一覧も含め、同じリクエスト上限を共有する。
    const get = reader(fetcher, state.token, check);
    let result;
    try {
      const repo = await historyRepository(get, repositoryId);
      check();
      if (!matches(project, repo)) return { status: 'unlinked' };
      const data = await history(get, repo);
      const after = await historyRepository(get, repositoryId);
      if (after.name !== repo.name || after.branch !== repo.branch || !matches(project, repo))
        return { status: 'stale' };
      result = {
        ...data,
        projectId,
        selectionRevision,
        githubLinkVersion,
        version: state.version,
        repositoryId,
        fullName: repo.name,
        defaultBranch: repo.branch,
        tree: branchTree({
          branches: data.branches.map(({ name, sha }) => ({ id: name, name, sha })),
          commits: data.commits,
          trunk: { id: repo.branch },
        }),
      };
    } catch (error) {
      check();
      if (reason(error) === expired) {
        reset(session);
        return { status: 'disconnected' };
      }
      return { status: historyFailure(error) };
    }
    check();
    return result;
  } catch {
    return { status: 'stale' };
  }
}

export async function handle(
  { c, method, url, body, session },
  fetcher = fetch,
  override = process.env.ACH_GITHUB_CLIENT_ID,
  app = distribution,
) {
  if (!session) return;
  if (url.pathname === '/api/github/history' && method === 'GET')
    return projectHistory(c, url.searchParams, session, current(session), fetcher);
  if (url.pathname !== '/api/github') return;
  const { clientId, slug } = githubApp(override, app);
  let state = current(session);
  let selection;
  const check = () => {
    if (selection !== undefined && readProjects(c).selectionRevision !== selection)
      throw new GitHubError('案件が変わりました。再取得してください。');
    if (current(session) !== state) throw new GitHubError(expired);
  };
  const status = () => {
    const s = current(session);
    return {
      configured: !!clientId,
      slug,
      version: s.version,
      login: s.login,
      code: s.code,
      until: s.until,
      wait: s.code ? Math.max(0, s.next - Date.now()) : undefined,
    };
  };
  if (method === 'GET') return status();
  if (method !== 'POST' || !clientId) return;
  // 承認と取消がすれ違っても、この認証試行だけを取り消す。
  if (body?.action === 'cancel' && state.approvedFrom && state.approvedFrom === body.version) {
    reset(session);
    return status();
  }
  if (body?.version !== state.version) return { ...status(), error: '接続状態が変わりました。' };
  const action = body.action;
  if (action === 'logout' || action === 'cancel') {
    reset(session);
    return status();
  }
  try {
    if (action === 'login') {
      state = reset(session);
      const data = await device(fetcher, clientId);
      check();
      if (
        !data.device_code ||
        !/^[-A-Z0-9]{6,16}$/.test(data.user_code ?? '') ||
        !(data.expires_in > 0)
      )
        throw new GitHubError('Device Flow の設定を確認してください。');
      state.device = data.device_code;
      state.code = data.user_code;
      state.interval = Math.max(1, data.interval || 5) * 1000;
      state.next = Date.now() + state.interval;
      deadline(session, state, Math.min(900, data.expires_in));
      return status();
    }
    if (action === 'poll') {
      if (!state.device) return status();
      if (state.polling || Date.now() < state.next) return status();
      state.polling = true;
      const data = await device(fetcher, clientId, state.device);
      check();
      if (['slow_down', 'authorization_pending'].includes(data.error)) {
        if (data.error === 'slow_down') state.interval += 5000;
        state.next = Date.now() + state.interval;
        state.polling = false;
        return status();
      }
      if (!data.access_token)
        throw new GitHubError('承認されませんでした。再ログインしてください。');
      const user = await reader(fetcher, data.access_token, check)('/user');
      check();
      if (!user.login) throw new GitHubError(expired);
      state = reset(session);
      state.approvedFrom = body.version;
      state.token = data.access_token;
      state.login = user.login;
      deadline(session, state, Math.min(data.expires_in ?? 28800, 28800));
      return status();
    }
    if (!state.token) throw new GitHubError('ログインしてください。');
    if (action === 'progress') return { ...status(), progress: moveIssue(c, state, body) };
    const get = reader(fetcher, state.token, check);
    if (action === 'suggest') {
      const db = readProjects(c);
      selection = db.selectionRevision;
      const project = db.projects.find((p) => p.id === db.activeProjectId);
      const names = project ? remotes(project) : [];
      const list = await repositories(get, {
        match: names.length ? (repo) => names.some((remote) => matchesRemote(remote, repo)) : undefined,
      });
      check();
      const candidate = list.rows[0];
      list.rows = list.rows.map(({ id, name, updated }) => ({ id, name, updated }));
      const unique = names.length === 1 && list.rows.length === 1 && !list.next;
      if (unique && candidate.id === project.githubRepositoryId) {
        const verify = () => {
          check();
          const current = selected(c, project.id)?.project;
          const now = current ? remotes(current) : [];
          if (current?.directory !== project.directory || current?.githubLinkVersion !== project.githubLinkVersion ||
              current?.githubRepositoryId !== candidate.id || now.length !== 1 ||
              !matchesRemote(now[0], candidate))
            throw new GitHubError('案件とリポジトリを再確認してください。');
        };
        verify();
        const detail = await details(get, candidate);
        const allowed = await repositories(get, { id: candidate.id });
        verify();
        if (allowed.name !== candidate.name)
          throw new GitHubError('リポジトリが変わりました。再検索してください。');
        detail.projects = projects(c, candidate, body);
        detail.issues.board = issueBoard(c, state, detail);
        return { ...status(), list, detail, automatic: true };
      }
      return { ...status(), list, candidates: !!names.length };
    }
    if (action === 'list') {
      const list = await repositories(get, { query: body.query, page: body.page });
      check();
      return { ...status(), list };
    }
    if (['detail', 'link'].includes(action) && Number.isSafeInteger(body.id)) {
      selection = readProjects(c).selectionRevision;
      const repo = await repositories(get, { id: body.id });
      check();
      const detail = await details(get, repo);
      check();
      detail.projects = projects(c, repo, body);
      detail.issues.board = issueBoard(c, state, detail);
      check();
      return { ...status(), detail };
    }
  } catch (error) {
    if (state !== current(session)) return { stale: true };
    if (action === 'poll' || action === 'login' || reason(error) === expired) reset(session);
    return { ...status(), error: reason(error) };
  }
}
