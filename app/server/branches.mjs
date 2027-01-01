import { selectedContext } from '../services/projects/git-selection.mjs';
import { randomUUID } from 'node:crypto';
import {
  tips,
  history,
  localState,
  localTrees,
  describeLink,
  describeLinks,
} from '../services/tasks/local-tree.mjs';
import { readProjects, updateProjects } from '../storage/projects.mjs';
import { digest } from '../core/patch.mjs';
import { schedule } from '../services/tasks/branches.mjs';
import { handle as github } from './github.mjs';

function requireCurrent(ok) {
  if (!ok) throw new Error('案件・接続・タスクまたは計画が変わりました。再読込してください。');
}
function select(db, body) {
  const { projectId, planId, repositoryId, selectionRevision, githubLinkVersion } = body;
  const project = db.projects.find((p) => p.id === projectId);
  const plan = project?.plans?.find((p) => p.id === planId);
  requireCurrent(
    plan &&
      db.activeProjectId === projectId &&
      db.selectionRevision === selectionRevision &&
      Number.isSafeInteger(repositoryId) &&
      repositoryId > 0 &&
      repositoryId === project.githubRepositoryId &&
      Object.hasOwn(body, 'githubLinkVersion') &&
      githubLinkVersion === (project.githubLinkVersion ?? null),
  );
  const tasks = (project.tasks ?? []).filter((t) => t.planId === planId);
  const saved = project.branchPlans?.find(
    (p) => p.planId === planId && p.repositoryId === repositoryId,
  );
  const revision = digest(JSON.stringify([tasks, plan, saved]));
  if (body.action !== 'open') requireCurrent(revision === body.revision);
  return { project, plan, tasks, saved, revision };
}

function localTree(c, body) {
  const { action, projectId, planId, gitRoot, taskId, ref } = body;
  requireCurrent(projectId && !Object.hasOwn(body, 'repositoryId'));
  function target(db) {
    requireCurrent(db.activeProjectId === projectId);
    const project = db.projects.find((p) => p.id === projectId);
    const repo = selectedContext(c, db, projectId, gitRoot);
    const state = localState(project, planId, repo);
    requireCurrent(state.plan || planId === null);
    return state;
  }
  function validate(db) {
    const state = target(db);
    requireCurrent(
      body.activeProjectId === projectId &&
        db.selectionRevision === body.selectionRevision &&
        state.revision === body.revision,
    );
    return state;
  }
  if (action === 'localTarget') {
    const db = readProjects(c);
    const { revision, tasks } = target(db);
    return {
      activeProjectId: db.activeProjectId,
      gitRoot,
      selectionRevision: db.selectionRevision,
      revision,
      titles: tasks.map((t) => [t.id, t.title]),
    };
  }
  if (action === 'localOpen') {
    validate(readProjects(c));
    const refs = tips(gitRoot);
    const { commits, ...log } = history(gitRoot, refs);
    const trees = localTrees(refs, { ...log, commits });
    const state = validate(readProjects(c));
    const links = describeLinks(state, refs, body.selectionRevision);
    requireCurrent(JSON.stringify(refs) === JSON.stringify(tips(gitRoot)));
    validate(readProjects(c));
    return { ...refs, ...log, trees, links };
  }
  return updateProjects(c, (db) => {
    const state = validate(db);
    const { project, tasks, links, worktree } = state;
    requireCurrent(tasks.some((t) => t.id === taskId));
    const previous = links.find((l) => l.taskId === taskId && l.ref === ref);
    const branch = tips(gitRoot).branches.find((b) => b.ref === ref);
    requireCurrent((branch?.sha ?? null) === body.sha);
    if (action === 'localLink') {
      requireCurrent(!previous && branch && branch.generation === body.generation);
    } else {
      requireCurrent(previous);
      const saved = describeLink(previous, branch, state, db.selectionRevision);
      requireCurrent(body.token === saved.token);
      if (action === 'localConfirm') requireCurrent(branch && saved.state === 'uncertain');
      project.localBranchLinks = project.localBranchLinks.filter((l) => l !== previous);
    }
    if (action !== 'localUnlink') {
      (project.localBranchLinks ??= []).push({
        id: randomUUID(),
        worktree,
        taskId,
        planId,
        gitRoot,
        ref,
        sha: branch.sha,
        generation: branch.generation,
      });
    }
    const next = target(db);
    requireCurrent(next.worktree === worktree);
    return { revision: next.revision };
  });
}

export async function handle({ c, method, url, body, session }, read = github) {
  if (method !== 'POST' || url.pathname !== '/api/tasks/branches' || url.search) return;
  const { action, projectId, planId, repositoryId, base, version } = body;
  if (['localTarget', 'localOpen', 'localLink', 'localUnlink', 'localConfirm'].includes(action))
    return localTree(c, body);
  if (!['open', 'check', 'save', 'verify'].includes(action)) return;
  select(readProjects(c), body);
  const get = (path) => read({ c, method: 'GET', url: new URL(path, url), session });
  let names = body.names;
  if (action === 'save') {
    const history = await get('/api/github/history?' + new URLSearchParams({ projectId }));
    requireCurrent(
      ['ok', 'partial'].includes(history?.status) &&
        history.version === version &&
        history.repositoryId === repositoryId &&
        history.projectId === projectId &&
        history.selectionRevision === body.selectionRevision &&
        history.githubLinkVersion === body.githubLinkVersion &&
        history.branches.some((b) => b.name === base && b.sha === body.sha),
    );
    names = history.branches.map((b) => b.name);
  }
  const auth = await get('/api/github');
  requireCurrent(auth?.login && auth.version === version);
  function evaluate(db) {
    const { tasks, plan, saved, project, revision } = select(db, body);
    if (action === 'verify') return { revision };
    const opening = action === 'open';
    // 旧提案だけが参照する先行タスクの削除や、依存の逆転にも対応する。
    const basis = digest(
      JSON.stringify(
        tasks.map(({ id, title, description, dependsOn }) => [id, title, description, dependsOn]),
      ),
    );
    const revised = Boolean(opening && saved && saved.basis !== basis);
    let drafts = opening ? (saved?.rows ?? []) : body.rows;
    if (revised)
      drafts = drafts.map((row) => ({
        ...row,
        order: row.manual.includes('order') ? row.order : 1,
        extra: [],
        conflictTaskIds: [],
        reason: '',
        confirmed: false,
        unknowns:
          row.reason || row.unknowns.length || row.extra.length || row.conflictTaskIds.length
            ? ['タスク変更前の AI 提案を再確認してください。']
            : [],
      }));
    if (!opening)
      requireCurrent(
        drafts.length === tasks.length && tasks.every((t, i) => drafts[i].taskId === t.id),
      );
    const result = schedule(tasks, drafts, names, Boolean(plan.material));
    const response = {
      ...result,
      revised,
      base: opening ? saved?.base : base,
      revision,
      taskIds: tasks.map((t) => t.id),
    };
    if (action === 'save') {
      if (result.errors.length) throw new Error(result.errors.join(' '));
      const rows = result.rows.map((row) => {
        const {
          taskId,
          branchName,
          order,
          assignee,
          manual,
          extra,
          conflictTaskIds,
          reason,
          unknowns,
          confirmed,
        } = row;
        return {
          taskId,
          branchName,
          order,
          assignee,
          manual,
          extra,
          conflictTaskIds,
          reason,
          unknowns,
          confirmed,
        };
      });
      const entry = { planId, repositoryId, base, rows, basis };
      if (saved) Object.assign(saved, entry);
      else (project.branchPlans ??= []).push(entry);
      response.revision = select(db, { ...body, action: 'open' }).revision;
    }
    return response;
  }
  return action === 'save' ? updateProjects(c, evaluate) : evaluate(readProjects(c));
}
