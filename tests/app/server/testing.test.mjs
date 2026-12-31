import { dashboard } from '../../../app/server/dashboard.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { handle, runLocal } from '../../../app/server/testing.mjs';

const projectId = 'PROJECT-' + randomUUID(),
  changeId = 'CHANGE-' + randomUUID(),
  designId = 'DESIGN-' + randomUUID(),
  checklistId = 'CHECKLIST-' + randomUUID(),
  itemId = 'ITEM-' + randomUUID(),
  specId = 'SPEC-' + randomUUID(),
  otherId = 'SPEC-' + randomUUID();
const body = { projectId, changeId, designId, selectedItems: [{ checklistId, itemId }] };
const scenarios = [
  {
    itemId,
    title: '空欄',
    precondition: 'ログイン済み',
    steps: ['保存'],
    input: '',
    expected: 0,
    kinds: ['unit', 'integration', 'regression'],
  },
];

function fixture(c = {}, api) {
  const project = {
    id: projectId,
    records: [
      { id: changeId, title: '変更案', specIds: [specId, otherId] },
      { id: designId, title: '設計', specIds: [specId] },
      { id: checklistId, title: '観点表', specIds: [] },
      ...[specId, otherId].map((id) => ({ id, title: id, specIds: [id] })),
    ],
    links: [],
    documents: [{ id: designId, content: JSON.stringify({ scenarios }) }],
    checklists: [{ id: checklistId, purpose: 'test', items: [{ id: itemId, text: '保存回数' }] }],
  };
  const db = { projects: [project], activeProjectId: projectId };
  const services = api
    ? undefined
    : {
        readProjects: () => db,
        updateProjects: (_, fn) => fn(db),
        createId: (prefix) => prefix + '-' + randomUUID(),
        upsertRecord: (p, r) => p.records.push(r),
        linkRecords: (p, l) => p.links.push(l),
      };
  api?.updateProjects(c, (data) => Object.assign(data, db));
  function request(path = '', data) {
    const url = new URL('/api/testing' + path, 'http://localhost');
    url.searchParams.set('projectId', projectId);
    return handle({ c, method: data ? 'POST' : 'GET', url, body: data }, services);
  }
  return { request, project, services };
}

test('ダッシュボードは実測の差、例外、未実施、旧版、最新再試験を区別', async () => {
  const { request, project, services } = fixture();
  const [a, b] = request('/generate', body).cases;
  request('/record', { projectId, caseId: a.id, actual: 1 });
  await runLocal(
    {},
    { projectId, caseId: b.id },
    () => {
      throw new Error('失敗');
    },
    services,
  );
  const { tests } = dashboard(project);
  assert.equal(tests.pending.length, 1);
  assert.deepEqual(
    tests.mismatch.map((t) => t.id),
    [a.id],
  );
  assert.deepEqual(
    tests.failed.map((t) => t.id),
    [b.id],
  );
  request('/record', { projectId, caseId: a.id, actual: 0 });
  assert.equal(dashboard(project).tests.mismatch.length, 0);
  assert.equal(dashboard(project).tests.passed, 1);
  project.documents[0].content = '改訂';
  assert.equal(dashboard(project).tests.unknown.length, 3);
});

test('別案件・別ケース・別変更の実測と削除済み履歴は現行の判定に含めない', () => {
  const { request, project } = fixture();
  const [row] = request('/generate', body).cases;
  request('/record', { projectId, caseId: row.id, actual: 0 });
  const testCase = project.testCases[0];
  const original = testCase.runs[0];
  for (const attributes of [
    { projectId: 'other' },
    { caseId: 'other' },
    { changeId: 'other' },
    { deleted: true },
    { deletedAt: 'yesterday' },
    { id: '' },
  ]) {
    testCase.runs = [{ ...original, ...attributes }];
    const { tests } = dashboard(project);
    assert.equal(tests.passed, 0);
    assert.equal(tests.unknown[0].id, row.id);
  }
  testCase.runs = [original, { ...original, projectId: 'other', status: 'failed' }];
  assert.equal(dashboard(project).tests.passed, 1);
  testCase.projectId = 'other';
  assert.equal(dashboard(project).total, 2);
});

test('再生成した同条件の現行ケースは旧版のみを置換し現行の失敗は残す', () => {
  const { request, project } = fixture();
  request('/generate', body);
  project.records[0].title = '変更案の改訂';
  const [row] = request('/generate', body).cases;
  request('/record', { projectId, caseId: row.id, actual: 1 });
  request('/generate', body);
  const result = dashboard(project);
  assert.equal(result.total, 6);
  assert.equal(result.tests.unknown.length, 0);
  assert.equal(result.tests.mismatch[0].id, row.id);
  assert.equal(project.testCases.length, 9);
});

test('生成版とローカル実行は省略可能な第2引数を渡さない', async () => {
  const { request, services } = fixture();
  const row = request('/generate', {
    ...body,
    scenarios: [{ ...scenarios[0], input: 1, expected: 1 }],
  }).cases[0];
  const add = (n, delta = 0) => n + delta;
  const { default: verify } = await import(
    'data:text/javascript;base64,' + Buffer.from(row.source).toString('base64')
  );
  assert.equal(await verify(add), 1);
  const run = await runLocal({}, { projectId, caseId: row.id }, add, services);
  assert.equal(run.status, 'passed');
  assert.equal(run.actual, 1);
});

test('共通仕様のない組は直接の関連が必要で、片側の仕様には結果を付けない', () => {
  const { request, project } = fixture();
  project.records[0].specIds = [otherId];
  project.links.push({ fromId: designId, toId: checklistId, relation: 'uses' });
  assert.throws(() => request('/generate', body), /直接の関連/);
  assert.deepEqual(request().cases, []);
  project.links.push({ fromId: changeId, toId: designId, relation: 'basedOn' });
  assert.throws(() => request('/generate', { ...body, specIds: [otherId] }), /共通仕様/);
  const row = request('/generate', body).cases[0];
  const run = request('/record', { projectId, caseId: row.id, actual: 0 });
  assert.equal(run.status, 'passed');
  for (const id of [row.id, run.id])
    assert.deepEqual(project.records.find((r) => r.id === id).specIds, []);
  for (const id of [specId, otherId]) assert.deepEqual(request('?specId=' + id).cases, []);
  project.links = project.links.filter((l) => l.relation !== 'basedOn' || l.fromId !== changeId);
  assert.equal(request().cases[0].needsReview, true);
});

test('複数の共通仕様から検証対象だけを指定できる', () => {
  const { request, project } = fixture();
  project.records[1].specIds.push(otherId);
  const row = request('/generate', { ...body, specIds: [specId] }).cases[0];
  assert.deepEqual(row.specIds, [specId]);
  assert.deepEqual(request('?specId=' + otherId).cases, []);
});

test('アクティブなプロジェクトと表・項目の組を検証する', () => {
  const { request, project } = fixture();
  assert.equal(request('/other'), undefined);
  for (const selectedItems of [
    undefined,
    [],
    [{}],
    [{ itemId }],
    [{ checklistId }],
    [{ checklistId, itemId: 'bad' }],
    [{ checklistId: 'bad', itemId }],
    [...body.selectedItems, ...body.selectedItems],
  ]) {
    assert.throws(() => request('/generate', { ...body, selectedItems }));
  }
  for (const id of [undefined, 'other'])
    assert.throws(() => request('/generate', { ...body, projectId: id }));
  for (const patch of [{ purpose: 'review' }, { purpose: 'test', deleted: true }]) {
    Object.assign(project.checklists[0], patch);
    assert.throws(() => request('/generate', body), /所属/);
  }
  assert.deepEqual(request().cases, []);
});

test('実行中の変更を検出し、過去の結果を残して再確認を求める', async () => {
  const { request, project, services } = fixture();
  const caseId = request('/generate', { ...body, scenarios }).cases[0].id;
  const args = { projectId, caseId };
  request('/record', { ...args, actual: 0 });
  await assert.rejects(
    runLocal(
      {},
      args,
      () => {
        project.records[0].patch = '変更';
        return 0;
      },
      services,
    ),
    /再生成/,
  );
  const row = request().cases[0];
  assert.equal(row.needsReview, true);
  assert.equal(row.status, 'pending');
  assert.equal(row.runs.length, 1);
  assert.throws(() => request('/record', { ...args, actual: 1 }), /再生成/);
  assert.deepEqual(request('?specId=other').cases, []);
  project.records[0].status = 'superseded';
  assert.throws(() => request('/generate', body));
});

test('提案から全承認への進行だけでは合否を失わず、条件変更・失効では再確認する', () => {
  const { request, project } = fixture();
  const change = project.records[0];
  const patch = 'diff --git a/a b/a\n--- a/a\n+++ b/a\n@@ -1 +1 @@\n-a\n+b\n';
  const digest = createHash('sha256').update(patch).digest('hex');
  const base = { tree: 'original' };
  const blocks = [
    {
      id: digest,
      file: 'diff --git a/a b/a',
      range: '@@ -1 +1 @@',
      reason: '修正',
      itemId: 'ITEM-1',
    },
  ];
  Object.assign(change, {
    patch,
    digest,
    blocks,
    base,
    impact: { base },
    files: [{ path: 'a' }],
    approvals: [],
    status: 'proposed',
  });
  const [pass, fail] = request('/generate', body).cases;
  const runs = [pass, fail].map((row, actual) =>
    request('/record', { projectId, caseId: row.id, actual }),
  );
  change.status = 'applied';
  assert.ok(request().cases.every((row) => row.needsReview));
  change.approvals.push({ changeId, digest, blocks });
  const verified = request().cases;
  assert.deepEqual(
    verified.map((r) => r.status),
    ['passed', 'failed', 'pending'],
  );
  assert.deepEqual(
    verified.flatMap((r) => r.runs),
    runs,
  );
  project.testCases[0].input = '別の入力';
  assert.equal(request().cases[0].needsReview, true);
  assert.throws(() => request('/record', { projectId, caseId: pass.id, actual: 0 }), /再生成/);
  project.checklists[0].items[0].text = '別の条件';
  assert.equal(request().cases[1].needsReview, true);
  project.checklists[0].items[0].text = '保存回数';
  change.status = 'superseded';
  assert.equal(request().cases[1].status, 'pending');
  assert.deepEqual(request().cases[1].runs, [runs[1]]);
});

async function workflow(c, api) {
  const { request, services } = fixture(c, api);
  const rows = request('/generate', body).cases;
  assert.equal(rows.length, 3);
  const args = { projectId, caseId: rows[0].id };
  const failure = request('/record', { ...args, actual: 1 });
  assert.deepEqual(failure.diff, [{ path: [], expected: 0, actual: 1 }]);
  assert.ok(failure.cause && failure.suggestion);
  const success = await runLocal(
    c,
    { projectId, caseId: rows[1].id },
    (input) => (input ? 1 : 0),
    services,
  );
  const cases = request('?specId=' + specId).cases;
  assert.deepEqual(
    cases.map((row) => row.status),
    ['failed', 'passed', 'pending'],
  );
  assert.deepEqual(cases[1].runs, [success]);
  assert.deepEqual(request('?specId=' + otherId).cases, []);
  if (api) {
    const p = api.readProjects(c).projects[0];
    const ids = api.related(p, success.id).records.map((r) => r.id);
    for (const id of [changeId, designId, checklistId, rows[1].id]) assert.ok(ids.includes(id));
    assert.ok(
      !api.related(p, otherId).records.some((r) => [success.id, rows[1].id].includes(r.id)),
    );
    api.updateProjects(c, (db) => {
      db.projects[0].records.find((r) => r.id === changeId).status = 'superseded';
    });
    const latest = api.readProjects(c).projects[0];
    for (const id of [specId, changeId, success.id]) {
      const entry = api.related(latest, id).records.find((r) => r.id === success.id);
      assert.equal(entry.historical, true);
      assert.equal(entry.caseId, rows[1].id);
      assert.doesNotMatch(entry.title, /passed/);
      assert.equal(entry.status, undefined);
    }
    const invalid = request('?specId=' + specId).cases[1];
    assert.equal(invalid.status, 'pending');
    assert.equal(invalid.needsReview, true);
    assert.deepEqual(invalid.runs, [success]);
  }
}

test('設計資料から生成し、手動と自動の結果を仕様で検索する', () => workflow({}));

const storage = new URL('../../../app/storage/projects.mjs', import.meta.url);

// fe6fb94 の和集合索引と合否入りタイトルを、現行の生成処理を通さず再現する。
function legacyFixture() {
  const { project, request } = fixture();
  const design = project.records.find((r) => r.id === designId);
  const unrelated = project.records.find((r) => r.id === changeId);
  unrelated.specIds = [otherId];
  const valid = { id: 'CHANGE-' + randomUUID(), title: '正当な変更', specIds: [specId] };
  project.records.push(valid);
  project.testCases = [];
  function add(change) {
    const id = 'TEST-' + randomUUID();
    const title = '保存件数';
    const specIds = [...new Set([...change.specIds, ...design.specIds])];
    const sourceHash = createHash('sha256')
      .update(JSON.stringify([change, design, project.documents[0].content]))
      .digest('hex');
    const run = {
      id: 'RUN-' + randomUUID(),
      status: 'passed',
      actual: 0,
      diff: [],
      executedAt: '2026-01-01T00:00:00.000Z',
    };
    const row = {
      id,
      title,
      changeId: change.id,
      designId,
      checklistId,
      specIds,
      sourceHash,
      expected: 0,
      status: 'passed',
      runs: [run],
    };
    project.testCases.push(row);
    project.records.push(
      { id, title, specIds },
      { id: run.id, title: title + ' / passed', specIds },
    );
    project.links.push(
      { fromId: id, toId: change.id, relation: 'verifies' },
      { fromId: id, toId: designId, relation: 'basedOn' },
      { fromId: id, toId: checklistId, relation: 'uses' },
      { fromId: run.id, toId: id, relation: 'executes' },
    );
    return row;
  }
  return { project, request, bad: add(unrelated), good: add(valid) };
}

test('旧版の無関係なケースは仕様別一覧から外し、全件一覧に実測履歴を残す', () => {
  const { project, request, bad, good } = legacyFixture();
  const before = structuredClone(project);
  assert.deepEqual(request('?specId=' + otherId).cases, []);
  const selected = request('?specId=' + specId).cases;
  assert.deepEqual(
    selected.map((row) => row.id),
    [good.id],
  );
  assert.equal(selected[0].status, 'passed');
  const history = request().cases.find((row) => row.id === bad.id);
  assert.equal(history.needsReview, true);
  assert.equal(history.status, 'pending');
  assert.deepEqual(history.specIds, []);
  assert.deepEqual(history.runs, before.testCases[0].runs);
  assert.throws(() => request('/record', { projectId, caseId: bad.id, actual: 0 }), /再生成/);
  assert.deepEqual(project, before);
});

test(
  'テスト画面を開く前の関連検索で旧版の誤った関連を除き、保存履歴を変更しない',
  { skip: !existsSync(storage) },
  async (t) => {
    const { readProjects, updateProjects } = await import(storage);
    const { related } = await import('../../../app/core/trace.mjs');
    const { handle: projects } = await import('../../../app/server/projects.mjs');
    const dir = mkdtempSync(join(tmpdir(), 'legacy-testing-'));
    t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5 }));
    const c = { dir, root: dir, file: join(dir, 'state.json') };
    const { project, bad, good } = legacyFixture();
    updateProjects(c, (db) => {
      db.projects.push(project);
      db.activeProjectId = projectId;
    });
    const file = join(dir, 'projects.json');
    const original = readFileSync(file);
    const saved = readProjects(c).projects[0];
    const before = structuredClone(saved);
    const url = new URL(
      '/api/related?projectId=' + projectId + '&id=' + specId,
      'http://localhost',
    );
    const result = projects({ c, method: 'GET', url });
    assert.deepEqual(result, related(saved, specId));
    const invalid = new Set([bad.id, bad.runs[0].id, changeId, otherId]);
    assert.ok(!result.records.some((r) => invalid.has(r.id)));
    assert.ok(!result.links.some((l) => invalid.has(l.fromId) || invalid.has(l.toId)));
    for (const id of [good.id, good.runs[0].id, designId, good.changeId])
      assert.ok(result.records.some((r) => r.id === id));
    assert.ok(result.links.some((l) => l.fromId === good.id && l.toId === good.changeId));
    assert.ok(!result.records.some((r) => r.title.includes('passed')));
    assert.ok(
      !related(saved, otherId).records.some((r) =>
        [bad.id, bad.runs[0].id, designId, specId].includes(r.id),
      ),
    );
    assert.deepEqual(saved, before);
    url.pathname = '/api/testing';
    const rows = handle({ c, method: 'GET', url }).cases;
    assert.deepEqual(rows.find((row) => row.id === bad.id).runs, bad.runs);
    assert.deepEqual(readFileSync(file), original);
  },
);
test('共通基盤での保存・再読込と双方向検索', { skip: !existsSync(storage) }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'testing-'));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5 }));
  await workflow(
    { dir, root: dir, file: join(dir, 'state.json') },
    { ...(await import(storage)), ...(await import('../../../app/core/trace.mjs')) },
  );
});

test('候補は他案件の観点と改変した選択を拒み、未確認を実測値と比較しない', () => {
  const { project, request } = fixture();
  project.documents = [
    { id: specId, type: 'SPEC', title: '仕様', content: '氏名を保存する' },
    { id: designId, type: 'DESIGN', title: '設計', content: '手順：保存' },
  ];
  const input = { ...body, kind: 'regression', specIds: [specId] };
  const preview = () => request('/generate_test_cases', input);
  project.checklists[0].projectId = '別案件';
  assert.throws(preview, /所属/);
  project.checklists[0].projectId = projectId;
  const { candidates } = preview();
  const selected = candidates.map((r) => r.proposal.key);
  const save = (patch = {}) =>
    request('/register', { ...input, confirmed: true, selected, ...patch });
  assert.throws(() => save({ selected: [selected[0], 'unknown'] }), /変更/);
  assert.throws(() => save({ kind: 'unit' }), /変更/);
  assert.equal(project.testCases, undefined);
  const { cases } = save();
  assert.equal(cases.length, 3);
  assert.throws(
    () => request('/record', { projectId, caseId: cases[0].id, actual: '未確認' }),
    /未確認/,
  );
  assert.ok(cases.every((r) => r.status === 'pending' && !r.runs.length));
  assert.equal(project.links.length, 9);
  assert.equal(dashboard(project).tests.unknown.length, 3);
});

test('矛盾した整数範囲は全分類で記録と実行を拒否し、範囲指定なしなら明示入力で照合する', async () => {
  for (const range of ['整数範囲：20〜30\n', '整数範囲：1〜10\n', '']) {
    const { project, request, services } = fixture();
    project.documents = [
      {
        id: specId,
        type: 'SPEC',
        title: '数量',
        content: (range ? '整数範囲：1〜10\n' : '') + '正常系：保存\n異常系：拒否\n境界値：保存',
      },
      {
        id: designId,
        type: 'DESIGN',
        title: '編集',
        content:
          range + '前提条件：表示済み\n手順：入力\n正常系入力：5\n異常系入力：11\n境界値入力：1',
      },
    ];
    const input = { ...body, kind: 'unit', specIds: [specId] };
    const { candidates } = request('/generate_test_cases', input);
    const { cases } = request('/register', {
      ...input,
      confirmed: true,
      selected: candidates.map((r) => r.proposal.key),
    });
    for (const row of cases) {
      const target = { projectId, caseId: row.id };
      const record = () => request('/record', { ...target, actual: row.expected });
      if (range.startsWith('整数範囲：20')) {
        assert.throws(record, /整数範囲.*矛盾/);
        let calls = 0;
        await assert.rejects(
          runLocal(
            {},
            target,
            () => {
              calls++;
              return row.expected;
            },
            services,
          ),
          /整数範囲.*矛盾/,
        );
        assert.equal(calls, 0);
        assert.deepEqual(row.runs, []);
      } else {
        assert.equal(record().status, 'passed');
      }
    }
    if (!range) {
      assert.equal(dashboard(project).tests.passed, cases.length);
      project.documents[0].content += '\n仕様改訂';
      assert.equal(dashboard(project).tests.unknown.length, cases.length);
      const revised = request('/generate_test_cases', input).candidates;
      request('/register', {
        ...input,
        confirmed: true,
        selected: revised.map((r) => r.proposal.key),
      });
      const overview = dashboard(project);
      assert.equal(overview.total, cases.length);
      assert.equal(overview.tests.pending.length, cases.length);
      assert.equal(overview.tests.passed, 0);
    }
  }
});
