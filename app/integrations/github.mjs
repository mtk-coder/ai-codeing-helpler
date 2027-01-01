// 外部エラー本文・ヘッダー・URL はローカルの例外や応答に含めない。
export class GitHubError extends Error {}
export const expired = '認証が失効しました。再ログインしてください。';
const limited = '取得制限中。時間をおいて更新してください。';
const forbidden = '権限不足または対象なし';
const unavailable = '未取得';
const budgetLimit = '取得制限（1操作100リクエストまで）';
export const reason = (error) => (error instanceof GitHubError ? error.message : unavailable);

export async function device(fetcher, clientId, code) {
  const body = new URLSearchParams({ client_id: clientId });
  if (code) {
    body.set('device_code', code);
    body.set('grant_type', 'urn:ietf:params:oauth:grant-type:device_code');
  }
  const response = await fetcher(
    'https://github.com/login/' + (code ? 'oauth/access_token' : 'device/code'),
    {
      method: 'POST',
      body,
      headers: { Accept: 'application/json' },
      redirect: 'error',
      signal: AbortSignal.timeout(15000),
    },
  );
  if (!response.ok)
    throw new GitHubError(
      response.status === 429
        ? limited
        : 'GitHub App の Client ID と Device Flow 設定を確認してください。',
    );
  return response.json();
}

export function reader(fetcher, token, check) {
  let budget = 100;
  return async (path) => {
    check();
    if (--budget < 0) throw new GitHubError(budgetLimit);
    const res = await fetcher('https://api.github.com' + path, {
      headers: {
        Authorization: 'Bearer ' + token,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2026-03-10',
      },
      redirect: 'error',
      signal: AbortSignal.timeout(15000),
    });
    check();
    if (res.status === 401) throw new GitHubError(expired);
    if (
      res.status === 429 ||
      (res.status === 403 &&
        (res.headers.has('retry-after') || res.headers.get('x-ratelimit-remaining') === '0'))
    )
      throw new GitHubError(limited);
    if (res.status === 403 || res.status === 404) throw new GitHubError(forbidden);
    if (!res.ok) throw new GitHubError(unavailable);
    const data = await res.json();
    check();
    return data;
  };
}

async function* pages(get, path, key) {
  for (let page = 1; ; page++) {
    const data = await get(path + (path.includes('?') ? '&' : '?') + 'per_page=100&page=' + page);
    const rows = key ? data[key] : data;
    if (!Array.isArray(rows)) throw new GitHubError(unavailable);
    yield* rows;
    if (rows.length < 100 || (key && page * 100 >= data.total_count)) return;
  }
}

// 一覧も詳細・紐付けの再確認も同じ許可リストから解決する。
export async function repositories(get, { query = '', page = 1, id, match }) {
  if (typeof query !== 'string' || !Number.isSafeInteger(page) || page < 1)
    throw new GitHubError('検索条件が不正です。');
  const rows = [];
  let skip = (page - 1) * 10;
  for await (const installation of pages(get, '/user/installations', 'installations')) {
    if (!Number.isSafeInteger(installation.id) || installation.suspended_at) continue;
    for await (const repo of pages(
      get,
      '/user/installations/' + installation.id + '/repositories',
      'repositories',
    )) {
      const { id: repoId, full_name: name, default_branch: branch, updated_at: updated } = repo;
      if (
        !Number.isSafeInteger(repoId) ||
        typeof name !== 'string' ||
        !/^[a-z0-9-]+\/[a-z0-9_.-]+$/i.test(name) ||
        /\/\.{1,2}$/.test(name)
      )
        continue;
      if (id !== undefined) {
        if (id === repoId)
          return { id, name, branch, updated, permissions: installation.permissions };
        continue;
      }
      if (match && !match({ id: repoId, name })) continue;
      if (!name.toLowerCase().includes(query.trim().toLowerCase()) || skip-- > 0) continue;
      if (rows.length === 10) return { rows, page, next: true };
      rows.push({ id: repoId, name, updated, ...(match ? { branch, permissions: installation.permissions } : {}) });
    }
  }
  if (id !== undefined) throw new GitHubError(forbidden);
  return { rows, page, next: false };
}

async function collect(get, path, pulls) {
  const rows = [];
  for await (const row of pages(get, path + '?state=open&sort=updated&direction=desc')) {
    if (!pulls && row.pull_request) continue;
    if (!Number.isSafeInteger(row.number) || typeof row.title !== 'string')
      throw new GitHubError(unavailable);
    const item = { number: row.number, title: row.title };
    if (!pulls) {
      item.assigned = Array.isArray(row.assignees) ? row.assignees.length > 0 : null;
    } else {
      item.draft = row.draft;
      item.review = !!(row.requested_reviewers?.length || row.requested_teams?.length);
    }
    rows.push(item);
  }
  return { rows };
}

// GitHub は時系列順。最後の提出済みレビューだけを表示し、マージ可否は推定しない。
async function latestReview(get, path) {
  let latest = '提出なし';
  const labels = new Map([
    ['APPROVED', '承認'],
    ['CHANGES_REQUESTED', '変更要求'],
    ['COMMENTED', 'コメント'],
    ['DISMISSED', '却下'],
  ]);
  for await (const review of pages(get, path)) {
    if (review.state !== 'PENDING') latest = labels.get(review.state) ?? unavailable;
  }
  return latest;
}

export async function details(get, repo) {
  const { id, name, branch, updated, permissions } = repo;
  const path = '/repos/' + name;
  async function part(permission, run) {
    if (!['read', 'write'].includes(permissions?.[permission])) return { error: forbidden };
    try {
      return await run();
    } catch (error) {
      if (reason(error) === expired) throw error;
      return { error: reason(error) };
    }
  }
  const issues = await part('issues', () => collect(get, path + '/issues', false));
  const pulls = await part('pull_requests', () => collect(get, path + '/pulls', true));
  const ci = await part('actions', async () => {
    if (!branch) throw new GitHubError(unavailable);
    const { workflow_runs: runs } = await get(
      path + '/actions/runs?branch=' + encodeURIComponent(branch) + '&per_page=1',
    );
    if (!Array.isArray(runs)) throw new GitHubError(unavailable);
    if (!runs.length) return { result: '未実行' };
    const run = runs[0];
    if (!Number.isSafeInteger(run.id) || !run.status) throw new GitHubError(unavailable);
    return { id: run.id, name: run.name, result: run.conclusion || run.status };
  });
  for (const pull of pulls.rows ?? []) {
    const result = await part('pull_requests', () =>
      latestReview(get, path + '/pulls/' + pull.number + '/reviews'),
    );
    pull.latestReview = result.error ?? result;
  }
  return { id, name, branch, updated, issues, pulls, ci, fetched: new Date().toISOString() };
}

export function historyFailure(error) {
  const message = reason(error);
  if (message === forbidden) return 'forbidden';
  if (message === limited || message === budgetLimit) return 'limited';
  return 'unavailable';
}

export async function historyRepository(get, id) {
  const repo = await repositories(get, { id });
  if (!['read', 'write'].includes(repo.permissions?.contents)) throw new GitHubError(forbidden);
  if (typeof repo.branch !== 'string' || !repo.branch) throw new GitHubError(unavailable);
  return repo;
}

const scope = { branchLimit: 30, commitsPerTip: 100 };

// 著者や本文は渡さず、コミットを見分けるための件名の1行目と日時だけを取り出す。
function summary(commit) {
  const date = commit?.committer?.date;
  return {
    subject:
      typeof commit?.message === 'string' ? commit.message.split('\n', 1)[0].slice(0, 180) : '',
    date: typeof date === 'string' && !Number.isNaN(Date.parse(date)) ? date : null,
  };
}

function shaOf(row) {
  if (typeof row?.sha !== 'string' || !/^[0-9a-f]{40}$/.test(row.sha))
    throw new GitHubError(unavailable);
  return row.sha;
}

export async function history(get, repo) {
  const path = '/repos/' + repo.name;
  const rows = await get(path + '/branches?per_page=' + (scope.branchLimit + 1));
  if (!Array.isArray(rows)) throw new GitHubError(unavailable);
  const branches = rows.slice(0, scope.branchLimit).map(({ name, commit }) => {
    if (typeof name !== 'string' || !name) throw new GitHubError(unavailable);
    return { name, sha: shaOf(commit) };
  });
  const bySha = new Map();
  let failure;
  // 一覧は名前順のため、既定ブランチが上限の外なら最後の1本と入れ替える。本数は増やさない。
  if (
    repo.branch &&
    rows.length > scope.branchLimit &&
    !branches.some((b) => b.name === repo.branch)
  ) {
    try {
      const row = await get(path + '/branches/' + encodeURIComponent(repo.branch));
      if (row.name === repo.branch)
        branches[branches.length - 1] = { name: row.name, sha: shaOf(row.commit) };
    } catch (error) {
      if (reason(error) === expired) throw error;
      // 取れなくても一覧は示す。起点がないことは画面で知らせる。
      if (historyFailure(error) === 'limited') failure = 'limited';
    }
  }
  // 同じ先端だけをまとめる。先に見た履歴の途中にある先端も独立した起点にする。
  for (const tip of new Set(branches.map((b) => b.sha))) {
    try {
      const list = await get(path + '/commits?sha=' + tip + '&per_page=' + scope.commitsPerTip);
      if (!Array.isArray(list) || list.length > scope.commitsPerTip || shaOf(list[0]) !== tip)
        throw new GitHubError(unavailable);
      const page = list.map((row) => ({
        sha: shaOf(row),
        parents: row.parents.map(shaOf),
        ...summary(row.commit),
      }));
      for (const commit of page) bySha.set(commit.sha, commit);
    } catch (error) {
      if (reason(error) === expired) throw error;
      failure = historyFailure(error);
      if (failure === 'limited') break;
    }
  }
  const commits = [...bySha.values()];
  const incomplete =
    rows.length > scope.branchLimit ||
    commits.some((commit) => commit.parents.some((parent) => !bySha.has(parent)));
  if (!failure && incomplete) failure = 'truncated';
  return {
    status: failure ? 'partial' : branches.length ? 'ok' : 'empty',
    ...(failure && { reason: failure }),
    scope,
    truncated: !!failure,
    moreBranches: rows.length > scope.branchLimit,
    branches,
    commits,
  };
}
