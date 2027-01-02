import { randomUUID } from 'node:crypto';
import { readWithVersions, updateProjects } from '../storage/projects.mjs';
import { findVersion } from '../storage/versions.mjs';
import * as trace from '../core/trace.mjs';
import { changeTasks, indexTask } from '../services/tasks/plan.mjs';
import { analyze } from '../services/review/spec-change.mjs';

const pending = new Map();
function check(ok) {
  if (!ok) throw new Error('案件・仕様・対象または確認内容が変わりました。再分析してください。');
}

export function handle({ c, method, url, body }) {
  if (method !== 'POST' || url.pathname !== '/api/spec-change') return;
  const { action, projectId, specId, version, planId, targetIds, confirmation, base } = body;
  check(['analyze', 'preview', 'create'].includes(action));
  function run(db, sql) {
    const project = db.projects.find((p) => p.id === projectId && projectId === db.activeProjectId);
    check(
      project &&
        (!c.sqlite || !c.root || project.directory === c.root) &&
        typeof specId === 'string' &&
        specId.startsWith('SPEC-'),
    );
    const from = base === undefined ? null : findVersion(sql, projectId, specId, String(base));
    if (base !== undefined && typeof from?.body !== 'string')
      throw new Error('選んだ版の本文が残っていません。比較元で別の版を選んでください。');
    const result = analyze(project, specId, {
      local: true,
      ...(from && { base: { digest: from.digest, content: from.body } }),
    });
    if (!result)
      throw new Error(
        from
          ? '選んだ版と現在の仕様書に違いはありません。'
          : '比較できる旧版がありません。比較元で別の版を選ぶか、仕様本文の改訂後に分析してください。',
      );
    if (action === 'analyze') return { ...result, selectionRevision: db.selectionRevision };
    check(
      db.selectionRevision === body.selectionRevision &&
        result.version === version &&
        result.plans.some((p) => p.id === planId) &&
        Array.isArray(targetIds) &&
        targetIds.length &&
        targetIds.length <= 50 &&
        new Set(targetIds).size === targetIds.length,
    );
    const plan = project.plans.find((p) => p.id === planId);
    const selected = targetIds.map((id) => {
      const target = result.targets.find((t) => t.id === id);
      check(target && !target.existing && target.certainty !== '未確認');
      return target;
    });
    const binding = JSON.stringify([
      projectId,
      db.selectionRevision,
      specId,
      version,
      planId,
      targetIds,
      base ?? null,
    ]);
    if (action === 'preview') {
      const token = randomUUID();
      if (pending.size >= 256) pending.delete(pending.keys().next().value);
      pending.set(token, { binding, expires: Date.now() + 300000 });
      return {
        confirmation: token,
        plan: plan.title,
        targets: selected.map((t) => t.kind + ' ・ ' + t.title + ' ・ ' + t.id),
      };
    }
    const ticket = pending.get(confirmation);
    check(body.approved === true && ticket?.binding === binding && ticket.expires > Date.now());
    pending.delete(confirmation);
    const created = [];
    for (const t of selected) {
      const task = changeTasks(
        plan,
        [],
        {
          action: 'create',
          title: t.kind + 'を見直す ・ ' + t.title,
          description: '仕様改訂 ' + specId + ' に伴い ' + t.id + ' を確認し、必要な修正を行う。',
        },
        trace.createId,
      )[0];
      task.specIds = [specId];
      task.specChange = {
        key: t.key,
        targetId: t.id,
        revision: result.revision,
        version,
        certainty: t.certainty,
        reason: t.reason,
      };
      indexTask(project, task, trace, true);
      trace.linkRecords(project, { fromId: task.id, toId: t.id, relation: 'spec-change-target' });
      (project.tasks ??= []).push(task);
      created.push(task.id);
    }
    return { created };
  }
  return action === 'create' ? updateProjects(c, run) : readWithVersions(c, run);
}
