import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { context } from '../../app/integrations/git.mjs';
import { launch, patch, setup } from '../helpers/review.mjs';

const storage = new URL('../../app/storage/projects.mjs', import.meta.url);
const ready = [
  storage,
  ...['ai-rules', 'implementation'].map(
    (name) => new URL('../../app/server/' + name + '.mjs', import.meta.url),
  ),
].every((path) => existsSync(path));

test(
  '一部承認後のタスク削除は409になり指示・提案・承認履歴と関連を保持する',
  { skip: !ready },
  async (t) => {
    const { readProjects, updateProjects } = await import(storage);
    const from = Array.from({ length: 24 }, (_, i) => i + '\n').join('');
    const { repo, aux } = setup(t, 'note.txt', from);
    const diff = readFileSync(
      patch(aux, repo, from, 'new\n' + from.replace('23\n', 'end\n')),
      'utf8',
    );
    const c = context(repo);
    const projectId = 'PROJECT-a',
      planId = 'PLAN-a',
      checklistId = 'CHECKLIST-a',
      itemId = 'ITEM-a';
    updateProjects(c, (db) => {
      db.activeProjectId = projectId;
      db.projects.push({
        id: projectId,
        directory: c.root,
        plans: [{ id: planId, title: '計画', specIds: [], steps: [] }],
        records: [{ id: planId, title: '計画', specIds: [] }],
        links: [],
        checklists: [
          { id: checklistId, purpose: 'implementation', items: [{ id: itemId, text: '範囲' }] },
        ],
      });
    });
    const { url, request } = await launch(t, repo);
    async function post(path, fields, status = 200) {
      const res = await request('/api/' + path, {
        method: 'POST',
        headers: { Origin: url.origin, 'Content-Type': 'application/json' },
        body: JSON.stringify({ projectId, ...fields }),
      });
      const result = await res.json();
      assert.equal(res.status, status, result.error);
      return result;
    }
    await post('tasks', { action: 'create', planId, title: '対象' });
    const {
      tasks: [{ id: taskId }, other],
    } = await post('tasks', { action: 'create', planId, title: '独立' });
    const create = (kind) =>
      post('ai-rules', { action: 'create', kind, title: kind, text: '確認' });
    const input = {
      taskId,
      ai: 'Codex',
      ruleIds: [(await create('RULE')).id],
      templateId: (await create('TEMPLATE')).id,
      request: '修正',
      policy: { allowedPaths: ['note.txt'], deniedPaths: [], maxFiles: 1, maxLines: 5 },
    };
    const { previewId } = await post('ai-rules/instructions', { ...input, action: 'preview' });
    const { id: instructionId } = await post('ai-rules/instructions', {
      ...input,
      action: 'record',
      previewId,
    });
    await post('implementation/impact', { taskId, targets: [{ file: 'note.txt' }] });
    const change = await post('implementation/propose', {
      taskId,
      instructionId,
      checklistId,
      patch: diff,
      annotations: ['先頭', '末尾'].map((reason) => ({ itemId, reason })),
    });
    const remove = (id) => ({ action: 'delete', planId, taskId: id });
    async function assertProtected() {
      const before = readProjects(c);
      const file = join(c.dir, 'projects.json');
      const bytes = readFileSync(file);
      const rejected = await post('tasks', remove(taskId), 409);
      assert.match(rejected.error, /変更案/);
      assert.deepEqual(readFileSync(file), bytes);
      assert.deepEqual(readProjects(c), before);
    }
    await assertProtected();
    await post('implementation/apply', {
      gitRoot: c.root,
      taskId,
      changeId: change.id,
      digest: change.digest,
      selectionRevision: 1,
      approved: true,
      blockIds: [change.blocks[0].id],
    });
    const [project] = readProjects(c).projects;
    const proposal = project.records.find((r) => r.id === change.id);
    assert.equal(proposal.status, 'proposed');
    assert.equal(proposal.approvals.length, 1);
    assert.equal(project.aiRules.instructions[0].taskId, taskId);
    assert.ok(project.links.some((l) => l.fromId === taskId && l.toId === change.id));
    await assertProtected();
    await post('tasks', remove(other.id));
    assert.deepEqual(
      readProjects(c).projects[0].tasks.map((t) => t.id),
      [taskId],
    );
  },
);
