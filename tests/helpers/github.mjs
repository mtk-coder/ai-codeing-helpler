import { setup, git } from './review.mjs';
import { context } from '../../app/integrations/git.mjs';
import { updateProjects } from '../../app/storage/projects.mjs';

export function fixture(t) {
  const { repo } = setup(t);
  git(repo, 'remote', 'add', 'origin', 'git@github.com:Team/Repo.git');
  const c = context(repo);
  updateProjects(c, (db) => {
    db.projects.push({
      id: 'PROJECT-1',
      name: '案件A',
      directory: c.root,
      records: [],
      links: [],
      tasks: [{ status: 'done' }, { status: 'pending' }],
    });
    db.activeProjectId = 'PROJECT-1';
  });
  return c;
}
export function mockGitHub() {
  const state = { login: 'sample', calls: [] };
  state.fetch = async (url, options) => {
    const { pathname, hostname } = new URL(url);
    state.calls.push([hostname, pathname, options.method]);
    if (hostname === 'github.com' && options.method === 'POST') {
      state.clientId = options.body.get('client_id');
      if (pathname === '/login/device/code')
        return Response.json({
          user_code: 'TEST-CODE',
          device_code: 'hidden-device',
          interval: 1,
          expires_in: 900,
        });
      if (pathname === '/login/oauth/access_token')
        return Response.json(
          state.poll ?? { access_token: 'hidden-access', refresh_token: 'hidden-refresh' },
        );
    }
    if (
      hostname !== 'api.github.com' ||
      options.method ||
      options.headers.Authorization !== 'Bearer hidden-access'
    )
      throw Error('unexpected');
    if (state.invalid) return new Response('', { status: 401 });
    if (pathname === '/user') return Response.json({ login: state.login });
    if (pathname === '/user/installations')
      return Response.json({
        installations: [
          { id: 8, permissions: { issues: 'read', pull_requests: 'read', actions: 'read' } },
        ],
      });
    if (pathname === '/user/installations/8/repositories')
      return Response.json({
        repositories: [
          {
            id: 5,
            full_name: 'team/repo',
            default_branch: 'main',
            updated_at: '2026-01-01T00:00:00Z',
          },
        ],
      });
    if (pathname === '/repos/team/repo/issues')
      return (
        state.delay ??
        Response.json([
          { number: 1, title: '調査 <img>' },
          { number: 2, pull_request: {} },
        ])
      );
    if (pathname === '/repos/team/repo/pulls')
      return Response.json([{ number: 2, title: '変更', draft: true, requested_teams: [{}] }]);
    if (pathname === '/repos/team/repo/pulls/2/reviews')
      return Response.json([
        { state: 'APPROVED' },
        { state: 'CHANGES_REQUESTED', body: 'hidden-review' },
      ]);
    if (pathname === '/repos/team/repo/actions/runs')
      return Response.json({
        workflow_runs: [{ id: 10, name: 'CI', status: 'completed', conclusion: 'success' }],
      });
    throw Error('unexpected');
  };
  return state;
}
