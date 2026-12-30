import { detect } from '../../app/services/testing/detect.mjs';
import { report } from '../../app/services/review/tools.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { chatFixture } from '../helpers/chat-evidence.mjs';
import { launch, setup } from '../helpers/review.mjs';
import { context } from '../../app/integrations/git.mjs';
import { openRegistry, readProjects, updateProjects } from '../../app/storage/projects.mjs';
import * as ai from '../../app/core/ai-results.mjs';

const evidence = new URL('../../app/services/consistency/chat-evidence.mjs', import.meta.url);
const candidates = new URL('../helpers/chat-candidates.mjs', import.meta.url);

async function fixture(t, chat, sample) {
  const { project, ids, state, from, to } = await chatFixture(t, undefined, sample);
  const c = context(project.directory);
  const { projectId, taskId, instructionId } = ids;
  const [task] = project.tasks;
  const [instruction] = project.aiRules.instructions;
  task.dependsOn = [];
  if (sample)
    project.toolSettings = {
      revision: 1,
      disabled: [],
      tests: [
        {
          taskId,
          path: 'note.txt',
          exportName: 'double',
          ...(sample.test ?? { input: 3, expected: 6 }),
        },
      ],
    };
  if (sample?.runner) {
    task.planId = 'PLAN-1';
    project.plans = [{ id: task.planId, steps: [] }];
    project.records.push(...project.plans, { id: instructionId });
    project.links.push({ fromId: task.planId, toId: task.id, relation: 'hasTask' });
  }
  if (sample?.runner)
    project.toolSettings = {
      revision: 1,
      disabled: [],
      tests: [],
      runner: { ...sample.runner, detection: detect(project.directory).revision },
    };
  project.records.push({ id: 'SPEC-1', title: '仕様' });
  project.aiRules.templates = [{ id: 'TEMPLATE-1', text: '雛形' }];
  instruction.templateId = 'TEMPLATE-1';
  const [result] = project.aiResults;
  Object.assign(result, {
    status: 'success',
    ...ai.snapshotTargets(project, taskId, instruction.policy, ['note.txt']),
    instructionVersion: ai.instructionVersion(project, instruction),
  });
  if (!chat) {
    result.resultId = 'RESULT-1';
    delete result.evidenceRequired;
    delete result.chatStage;
    delete result.comparisonId;
    delete result.candidateId;
  }
  const other = setup(t);
  updateProjects(c, (db) => {
    db.activeProjectId = projectId;
    db.projects.push(project, {
      id: 'PROJECT-2',
      name: '別件',
      directory: other.repo,
      records: [],
      links: [],
    });
  });
  const read = () => readProjects(c).projects[0];
  const edit = (fn) => updateProjects(c, (db) => fn(db.projects[0], db));
  if (chat) {
    const { collectChatEvidence } = await import(evidence);
    const { answer, clear } = await import(candidates);
    const { generated, fingerprint } = await import(
      new URL('../../app/core/chat-plan.mjs', import.meta.url)
    );
    edit((p, db) => {
      const snapshot = collectChatEvidence(db, { projectId, taskId, ruleIds: instruction.ruleIds });
      assert.deepEqual(snapshot.issues, []);
      const row = p.aiResults[0];
      const { patch, blocks } = JSON.parse(row.text);
      const binding = 'test',
        candidateId = 'C1',
        comparisonId = 'COMPARISON-1';
      const comparison = structuredClone(clear);
      if (sample?.test) comparison.candidates[0].targets[0].functionName = 'double';
      const review = {
        ...row,
        chatStage: 'compare',
        status: 'compared',
        resultId: comparisonId,
        snapshot,
        binding,
        comparison,
        candidateId,
        selectedResultId: row.resultId,
        comparisonHash: fingerprint([binding, snapshot, comparison]),
      };
      delete review.text;
      delete review.evidenceRequired;
      delete review.comparisonId;
      const response = answer(
        patch,
        blocks.map((b) => b.reason),
      );
      if (sample?.test) for (const block of response.blocks) block.functionName = 'double';
      const checked = generated(
        JSON.stringify(response),
        snapshot,
        comparison.candidates[0],
        candidateId,
      );
      Object.assign(row, {
        chatStage: 'generate',
        binding,
        comparisonId,
        candidateId,
        chatBlocks: checked.blocks,
        text: checked.text,
      });
      review.toolReport = report(p, review, review, row.files);
      row.toolReport = report(p, review, row, row.files);
      row.seal = ai.candidateSeal(row, review);
      p.aiResults.unshift(review);
    });
  }
  const { url, request } = await launch(t, project.directory);
  const display = async () => {
    const response = await request('/api/implementation');
    assert.equal(response.status, 200);
    const data = await response.json();
    assert.doesNotMatch(JSON.stringify(data.changes), /selectionRevision|snapshot/);
    return data;
  };
  const initialView = await display();
  const post = async (path, body, status) => {
    const response = await request('/api/' + path, {
      method: 'POST',
      headers: { Origin: url.origin, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const data = await response.json();
    assert.doesNotMatch(JSON.stringify(data), /selectionRevision/);
    assert.equal(response.status, status, data.error);
    return data;
  };
  const propose = (status = 200) =>
    post(
      'implementation/propose',
      {
        projectId,
        taskId,
        instructionId,
        resultId: result.resultId,
        checklistId: 'CL-1',
        itemId: 'IT-2',
      },
      status,
    );
  const manual = () =>
    post(
      'implementation/propose',
      {
        projectId,
        taskId,
        instructionId,
        checklistId: 'CL-1',
        patch: JSON.parse(result.text).patch,
        annotations: JSON.parse(result.text).blocks.map((b) => ({ ...b, itemId: 'IT-2' })),
      },
      200,
    );
  const apply = (change, status = 200, view = initialView, indexes = [0]) =>
    post(
      'implementation/apply',
      {
        projectId,
        taskId,
        gitRoot: view.gitRoot ?? c.root,
        selectionRevision: view.selectionRevision,
        changeId: change.id,
        digest: change.digest,
        approved: true,
        blockIds: indexes.map((i) => change.blocks[i].id),
      },
      status,
    );
  const switchBack = async () => {
    for (const id of ['PROJECT-2', projectId])
      await post('projects', { action: 'switch', id }, 200);
  };
  const snapshot = () => [...state().slice(0, 3), read().records];
  return {
    read,
    edit,
    propose,
    manual,
    apply,
    display,
    initialView,
    switchBack,
    post,
    snapshot,
    from,
    to,
  };
}

const integrated =
  existsSync(evidence) &&
  existsSync(candidates) &&
  typeof ai.assertChatCandidateCurrent === 'function';
for (const chat of [false, true]) {
  test(
    (chat ? '採用候補' : '従来の保存結果') +
      'の部分承認後に仕様改訂したら最新の残差分でも HTTP 409',
    {
      skip: chat && !integrated ? '候補・根拠 API の結合時に実行' : false,
    },
    async (t) => {
      const { edit, read, propose, apply, display, initialView, snapshot, from, to } =
        await fixture(t, chat);
      const [head] = snapshot();
      // 送信するのは選択 ID のみ。段階や候補の省略で旧形式に戻さない。
      const initial = read();
      const incomplete = chat
        ? [
            (row) => delete row.chatStage,
            (row) => delete row.evidenceRequired,
            (row) => delete row.comparisonId,
            (row) => delete row.candidateId,
            (row) => delete row.chatBlocks,
          ]
        : [
            (row) => (row.chatStage = 'generate'),
            (row) => (row.chatBlocks = []),
            (row) => (row.candidateId = 'C1'),
            (row) => (row.evidenceRequired = false),
            (row) => (row.binding = 'test'),
          ];
      for (const damage of incomplete) {
        edit((p) => damage(p.aiResults.at(-1)));
        const saved = snapshot();
        await propose(409);
        assert.deepEqual(snapshot(), saved);
        edit((_, db) => (db.projects[0] = structuredClone(initial)));
      }
      const change = await propose();
      if (Number.isSafeInteger(initialView.selectionRevision)) {
        const unchanged = snapshot();
        await apply(change, 409, { gitRoot: initialView.gitRoot });
        await apply(change, 409, {
          ...initialView,
          selectionRevision: initialView.selectionRevision + 1,
        });
        assert.deepEqual(snapshot(), unchanged);
      }
      const partial = await apply(change);
      assert.notEqual(partial.digest, change.digest);
      assert.notEqual(partial.blocks[0].id, change.blocks[1].id);
      const before = snapshot();
      assert.deepEqual(before.slice(0, 3), [head, 'first\n' + from, 'first\n' + from]);
      const original = read();
      if (!chat) {
        edit((p) => delete p.records.find((row) => row.id === partial.id).sourceVersion);
        const unversioned = snapshot();
        assert.match((await display()).changes[0].blockedReason, /再分析.*新しい結果/);
        await apply(partial, 409);
        assert.deepEqual(snapshot(), unversioned);
        edit((_, db) => (db.projects[0] = structuredClone(original)));
      }
      const edits = [
        ...incomplete.map((damage) => (p) => damage(p.aiResults.at(-1))),
        (p) => (p.documents[0].content += '\n末尾の変更は禁止'),
        (p) => (p.documents[0].version = 2),
        (p) => (p.aiRules.instructions[0].instruction = '改訂'),
      ];
      if (chat)
        edits.push(
          (p) => (p.aiResults[0].candidateId = 'C2'),
          (p) => (p.aiResults[0].comparison.status = 'ambiguous'),
          (p) => (p.aiResults[0].comparison.status = 'conflict'),
          (p) => p.aiResults[1].chatBlocks.pop(),
        );
      for (const mutate of edits) {
        edit(mutate);
        await apply(partial, 409);
        assert.deepEqual(snapshot(), before);
        edit((_, db) => (db.projects[0] = structuredClone(original)));
      }
      const done = await apply(partial);
      assert.equal(done.approvals.length, 2);
      assert.deepEqual(snapshot().slice(0, 3), [head, to, to]);
    },
  );
}

test(
  '永続化した A→B→A 後は旧候補の取込・残承認を HTTP 409 で拒否',
  {
    skip: !integrated ? '候補・根拠 API の結合時に実行' : false,
  },
  async (t) => {
    for (const imported of [false, true]) {
      const { propose, apply, display, snapshot, switchBack } = await fixture(t, true);
      const pending = imported ? await apply(await propose()) : null;
      const before = snapshot();
      await switchBack();
      if (imported) {
        await apply(pending, 409);
        const current = await display();
        assert.match(current.changes[0].blockedReason, /再分析.*新しい結果/);
        await apply(pending, 409, current);
      } else await propose(409);
      assert.deepEqual(snapshot(), before);
    }
  },
);

test('表示時の選択世代を初回と残承認で要求し、往復後は手動案だけ再表示で承認できる', async (t) => {
  for (const isManual of [true, false]) {
    const { initialView, manual, propose, apply, display, switchBack, snapshot, from, to } =
      await fixture(t, false);
    if (!Number.isSafeInteger(initialView.selectionRevision)) {
      t.skip('選択世代を返す実装 API との結合時に実行');
      return;
    }
    const change = await (isManual ? manual() : propose());
    const [head] = snapshot();
    await apply(change, 409, { gitRoot: initialView.gitRoot });
    let visible = initialView;
    if (isManual) {
      await switchBack();
      await apply(change, 409, initialView);
      visible = await display();
      assert.deepEqual(snapshot().slice(0, 3), [head, from, from]);
    }
    const left = await apply(change, 200, visible);
    const held = snapshot();
    await switchBack();
    await apply(left, 409, visible);
    await apply(left, 409, { gitRoot: visible.gitRoot });
    const fresh = await display();
    assert.deepEqual(snapshot(), held);
    if (isManual) {
      await apply(left, 200, fresh);
      assert.deepEqual(snapshot().slice(0, 3), [head, to, to]);
    } else {
      assert.match(fresh.changes[0].blockedReason, /再分析.*新しい結果/);
      await apply(left, 409, fresh);
      assert.deepEqual(snapshot(), held);
    }
  }
});

test('候補全体の動作試験が合格でも、選択したブロックだけで期待値が異なれば反映しない', async (t) => {
  const middle = '\n'.repeat(15);
  const from =
    'export function double(x) {\n if (x === 3) return 6;' + middle + 'return x + 2;\n}\n';
  const to = from.replace('=== 3', '=== 0').replace('x + 2', 'x * 2');
  const { apply, propose, snapshot, initialView, edit } = await fixture(t, true, { from, to });
  const change = await propose();
  const before = snapshot();
  const rejected = await apply(change, 409);
  assert.match(rejected.error, /選択範囲の動作試験/);
  assert.deepEqual(snapshot(), before);
  const partial = await apply(change, 200, initialView, [1]);
  assert.equal(partial.approvals[0].testReceipt.status, 'passed');
  assert.equal(snapshot()[2], from.replace('x + 2', 'x * 2'));
  const held = snapshot();
  edit((p) => {
    p.toolSettings.tests[0].expected = 7;
  });
  await apply(partial, 409);
  assert.deepEqual(snapshot(), held);
  edit((p) => {
    p.toolSettings.tests[0].expected = 6;
    p.toolSettings.disabled = ['run_tests'];
  });
  await apply(partial, 409);
  assert.deepEqual(snapshot(), held);
  edit((p) => {
    p.toolSettings.disabled = [];
  });
  const applied = await apply(partial);
  assert.equal(applied.status, 'applied');
  assert.equal(snapshot()[2], to);
  assert.notDeepEqual(
    applied.approvals[0].testReceipt.targets,
    applied.approvals[1].testReceipt.targets,
  );
});

test(
  '実 Docker はクラスと複数関数を含む候補と部分承認を個別に検証し SQLite から復元',
  { skip: !process.env.ACH_TEST_PYTHON_IMAGE },
  async (t) => {
    const from =
      'class Price:\n    def total(self, x):\n        if x == 3: return 6\n' +
      '\n'.repeat(14) +
      '        return x + 2\n\ndef check():\n    assert Price().total(3) == 6\n\ncheck()\n';
    const to = from.replace('== 3', '== 0').replace('x + 2', 'x * 2');
    const runner = {
      runtime: 'docker',
      approved: true,
      image: process.env.ACH_TEST_PYTHON_IMAGE,
      files: [],
      cwd: '.',
      language: 'Python',
      manager: 'pip',
      version: '3.11',
      build: ['python3', '-m', 'py_compile', 'note.txt'],
      analysis: [],
      test: ['python3', 'note.txt'],
      timeout: 15,
    };
    const { propose, apply, read, snapshot, initialView, post, edit } = await fixture(t, true, {
      from,
      to,
      runner,
    });
    const row = read().aiResults.at(-1);
    assert.equal(row.toolReport.passed, true, JSON.stringify(row.toolReport));
    const args = { projectId: row.projectId, taskId: row.taskId, resultId: row.resultId };
    const check = await post(
      'implementation/tools/call',
      { name: 'run_tests', arguments: args },
      200,
    );
    assert.equal(check.status, 'passed');
    const change = await propose();
    const before = snapshot().slice(0, 3);
    assert.match((await apply(change, 409)).error, /test 失敗/);
    assert.deepEqual(snapshot().slice(0, 3), before);
    assert.equal(read().records.find((r) => r.id === change.id).lastTest.status, 'failed');
    const partial = await apply(change, 200, initialView, [1]);
    assert.equal(partial.approvals[0].testReceipt.status, 'passed');
    edit((p) => {
      p.toolSettings.runner.timeout = 6;
    });
    await apply(partial, 409);
    edit((p) => {
      p.toolSettings.runner.timeout = 15;
    });
    const done = await apply(partial);
    assert.equal(done.status, 'applied');
    assert.equal(snapshot()[2], to);
    const saved = read();
    const { aux } = setup(t);
    updateProjects(openRegistry(null, aux), (db) => {
      db.projects.push(saved);
      db.activeProjectId = saved.id;
    });
    const restored = readProjects(openRegistry(null, aux)).projects[0];
    assert.deepEqual(restored.aiResults.at(-1).toolReport, row.toolReport);
    assert.deepEqual(restored.toolSettings, saved.toolSettings);
    assert.equal(restored.records.find((r) => r.id === change.id).approvals.length, 2);
  },
);

for (const [language, header, footer] of [
  ['javascript', 'export function double(x, y) {\n  return (', ');\n}\n'],
  ['typescript', 'export function double(x: number, y: number): number {\n  return (', ');\n}\n'],
  ['python', 'def double(x, y):\n    return (', ')\n'],
])
  test(language + ' の複数引数関数で承認済みの版と選択したブロックだけを再試験する', async (t) => {
    const from = header + 'x +' + '\n'.repeat(15) + '      y' + footer;
    const to = from.replace('x +', 'x *').replace('      y', '      2');
    const { apply, propose, snapshot, initialView } = await fixture(t, true, {
      from,
      to,
      test: { language, args: [2, 3], expected: 4 },
    });
    const change = await propose();
    const before = snapshot();
    const refused = await apply(change, 409);
    assert.match(refused.error, /選択範囲の動作試験/);
    assert.deepEqual(snapshot(), before);
    const partial = await apply(change, 200, initialView, [1]);
    assert.equal(partial.approvals[0].testReceipt.status, 'passed');
    assert.equal(snapshot()[2], from.replace('      y', '      2'));
    const complete = await apply(partial);
    assert.equal(complete.approvals[1].testReceipt.status, 'passed');
    assert.equal(snapshot()[2], to);
  });
