import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { digest } from '../../app/core/patch.mjs';
import { context, snapshot } from '../../app/integrations/git.mjs';
import { readProjects, updateProjects } from '../../app/storage/projects.mjs';
import { setup, launch, git, patch } from '../helpers/review.mjs';

const provider = new URL('../../app/core/ai-results.mjs', import.meta.url);
const projectId = 'PROJECT-1',
  planId = 'PLAN-1';

async function prepare(t, initial, { pending = false, legacy = false } = {}) {
  const { snapshotTargets, instructionVersion } = await import(provider);
  const before = Array.from({ length: 24 }, (_, i) => i + '\n').join('');
  const after = 'first\n' + before.replace('23\n', 'last\n');
  const { repo, file, aux } = setup(t, 'note.txt', before);
  const diff = readFileSync(patch(aux, repo, before, after), 'utf8');
  const c = context(repo);
  const plan = { id: planId, title: '合成計画', steps: [], specIds: [] };
  updateProjects(c, (db) => {
    db.activeProjectId = projectId;
    db.projects.push({
      id: projectId,
      directory: repo,
      plans: [plan],
      records: [plan],
      tasks: [],
      links: [],
      checklists: [
        { id: 'CHECKLIST-1', purpose: 'implementation', items: [{ id: 'ITEM-1', text: '範囲' }] },
      ],
    });
  });
  const { url, request } = await launch(t, repo);
  async function post(path, body, status = 200) {
    const res = await request('/api/' + path, {
      method: 'POST',
      headers: { Origin: url.origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectId, ...(path === 'implementation/apply' ? { selectionRevision: 1 } : {}), ...body }),
    });
    const data = await res.json();
    assert.equal(res.status, status, path + ' ' + (data.error ?? ''));
    return data;
  }
  // 索引を手組みすると、実際の upsertRecord とキー順が異なり版の不一致を誤検出する。
  const create = async (title, dependsOn = []) =>
    (await post('tasks', { action: 'create', planId, title, dependsOn })).tasks.at(-1).id;
  const update = (taskId, fields, status) =>
    post('tasks', { action: 'update', planId, taskId, ...fields }, status);
  const ids = [await create('先行A'), await create('先行B')];
  if (!pending) for (const id of ids) await update(id, { status: 'done' });
  const dependencies = (indices) => indices.map((i) => ids[i]);
  const taskId = await create('実装', dependencies(initial));
  await post('implementation/impact', { taskId, targets: [{ file: 'note.txt' }] });
  const instructionId = 'INSTRUCTION-1',
    resultId = 'RESULT-1';
  updateProjects(c, (db) => {
    const p = db.projects[0];
    const rule = { id: 'RULE-1', text: '小さな変更' },
      template = { id: 'TEMPLATE-1', text: '日本語' };
    const policy = { allowedPaths: ['note.txt'], deniedPaths: [], maxFiles: 1, maxLines: 3 };
    const instruction = {
      id: instructionId,
      taskId,
      ai: 'Claude',
      policy,
      instruction: '先頭と末尾を変更',
      ruleIds: [rule.id],
      templateId: template.id,
      specIds: [],
    };
    p.aiRules = { instructions: [instruction], rules: [rule], templates: [template] };
    const { analysisId, targetVersion, targetPaths } = snapshotTargets(p, taskId, policy, [
      'note.txt',
    ]);
    p.aiResults = [
      {
        projectId,
        taskId,
        instructionId,
        resultId,
        ai: instruction.ai,
        status: 'success',
        analysisId,
        targetVersion,
        targetPaths,
        instructionVersion: instructionVersion(p, instruction),
        text: JSON.stringify({ patch: diff, blocks: [{ reason: '先頭' }, { reason: '末尾' }] }),
      },
    ];
  });
  const state = () => [snapshot(c), readFileSync(file, 'utf8'), readProjects(c)];
  // #47 08d5717 の保存形式。送信時の依存先は共通索引から復元できない。
  function useLegacyVersion() {
    updateProjects(c, (db) => {
      const p = db.projects[0];
      const { instructions, rules, templates } = p.aiRules;
      const task = p.records.find((r) => r.id === taskId);
      p.aiResults[0].instructionVersion = digest(
        JSON.stringify([instructions[0], rules, templates[0], task]),
      );
    });
  }
  const proposal = {
    taskId,
    instructionId,
    resultId,
    checklistId: 'CHECKLIST-1',
    itemId: 'ITEM-1',
  };
  if (legacy) {
    const original = readProjects(c).projects[0];
    useLegacyVersion();
    const saved = state();
    await post('implementation/propose', proposal, 409);
    assert.deepEqual(state(), saved);
    // 部分適用済みの旧データを再現するため、初回承認までは現行版で準備する。
    updateProjects(c, (db) => {
      db.projects[0] = original;
    });
  }
  const change = await post('implementation/propose', proposal);
  const apply = (r, status) =>
    post(
      'implementation/apply',
      { gitRoot: c.root, taskId, changeId: r.id, digest: r.digest, approved: true, blockIds: [r.blocks[0].id] },
      status,
    );
  assert.equal(change.blocks.length, 2);
  if (pending) {
    const saved = state();
    await update(taskId, { status: 'in_progress' }, 409);
    await apply(change, 409);
    assert.deepEqual(state(), saved);
    await update(ids[0], { status: 'done' });
  }
  const partial = await apply(change);
  assert.equal(partial.approvals.length, 1);
  if (legacy) useLegacyVersion();
  assert.equal(git(repo, 'show', ':note.txt'), 'first\n' + before);
  assert.equal(readFileSync(file, 'utf8'), 'first\n' + before);
  return {
    changeDependencies: (indices) => update(taskId, { dependsOn: dependencies(indices) }),
    setPrior: (status) => update(ids[0], { status }),
    startBlocked: () => update(taskId, { status: 'in_progress' }, 409),
    reorderKeys: () =>
      updateProjects(c, (db) => {
        for (const rows of [db.projects[0].tasks, db.projects[0].records]) {
          const i = rows.findIndex((r) => r.id === taskId);
          rows[i] = Object.fromEntries(Object.entries(rows[i]).reverse());
        }
      }),
    reject: async () => {
      const saved = state();
      await apply(partial, 409);
      assert.deepEqual(state(), saved);
    },
    finish: async () => {
      const result = await apply(partial);
      assert.equal(result.approvals.length, 2);
      assert.equal(result.status, 'applied');
      assert.equal(readFileSync(file, 'utf8'), after);
      assert.equal(git(repo, 'show', ':note.txt'), after);
    },
  };
}

test('実タスク API と AI 提案の部分承認', { skip: !existsSync(provider) }, async (t) => {
  for (const [name, initial, next] of [
    ['追加', [], [0]],
    ['削除', [0], []],
    ['入替', [0], [1]],
  ]) {
    await t.test('完了済み依存先の' + name + 'で残りを拒否', async (t) => {
      const flow = await prepare(t, initial);
      await flow.changeDependencies(next);
      await flow.reject();
    });
  }
  await t.test('依存先の順序だけの変更は承認可能', async (t) => {
    const flow = await prepare(t, [0, 1]);
    await flow.changeDependencies([1, 0]);
    await flow.finish();
  });
  await t.test('タスクのキー順だけの変更は承認可能', async (t) => {
    const flow = await prepare(t, [0]);
    flow.reorderKeys();
    await flow.finish();
  });
  await t.test('同じ依存先が未完了なら着手と承認を拒否し、完了後は再開できる', async (t) => {
    const flow = await prepare(t, [0]);
    await flow.setPrior('pending');
    await flow.startBlocked();
    await flow.reject();
    await flow.setPrior('done');
    await flow.finish();
  });
  await t.test('送信時に未完了だった先行作業が完了すれば初回から承認できる', async (t) => {
    const flow = await prepare(t, [0], { pending: true });
    await flow.finish();
  });
  await t.test('依存なしでも旧形式の結果は取込と残承認を拒否し、履歴を保持する', async (t) => {
    const flow = await prepare(t, [], { legacy: true });
    await flow.reject();
  });
  await t.test('変更なしで連続承認できる', async (t) => {
    const flow = await prepare(t, [0]);
    await flow.finish();
  });
});
