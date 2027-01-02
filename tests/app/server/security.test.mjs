import test from 'node:test';
import assert from 'node:assert/strict';
import { handle } from '../../../app/server/security.mjs';
import { digest } from '../../../app/core/patch.mjs';
import { phaseGate } from '../../../app/services/tasks/phase-gate.mjs';
import { fixture } from '../../helpers/implementation.mjs';

const url = new URL('http://localhost/api/security');
const change = { id: 'CHANGE-1', specIds: ['SPEC-1', 'SPEC-2'], digest: 'a'.repeat(64) };
function setup() {
  const project = { id: 'P', records: [change], links: [] };
  const db = { activeProjectId: 'P', projects: [project, { id: 'Q', records: [], links: [] }] };
  let seq = 0;
  const load = () => ({
    readProjects: () => db,
    updateProjects: (_, fn) => fn(db),
    createId: (prefix) => prefix + '-' + ++seq,
    upsertRecord: (p, r) => p.records.push(r),
    linkRecords: (p, l) => p.links.push(l),
  });
  const get = () => handle({ url, method: 'GET' }, load);
  const post = (body) => handle({ url, method: 'POST', body: { projectId: 'P', ...body } }, load);
  return { db, project, get, post };
}
const create = { action: 'create', name: '認証', items: ['secretLog'] };
const inspect = {
  action: 'inspect',
  changeId: change.id,
  blocks: [
    {
      path: 'src/user.js',
      startLine: 4,
      code: 'saveUser();\nconsole.error({password:"fake-marker-479"});',
    },
  ],
};

test('入力復元用の版は変更案の本文を返さず、同じ ID でも内容変更を区別する', async () => {
  const { get, project } = setup();
  const patch = 'synthetic-fixture';
  const row = { ...change, patch, digest: digest(patch) };
  project.records[0] = row;
  const first = await get();
  assert.match(first.changeVersions[row.id], /^[a-f0-9]{64}$/);
  assert.doesNotMatch(JSON.stringify(first), /synthetic-fixture/);
  row.patch += '-edited';
  assert.deepEqual((await get()).changeVersions, {});
  row.digest = digest(row.patch);
  assert.notEqual((await get()).changeVersions[row.id], first.changeVersions[row.id]);
  row.status = 'superseded';
  assert.deepEqual((await get()).changeVersions, {});
});

test('表示後に同一 ID の変更案が変わると履歴・関連を変更せず最新の版だけ保存する', async () => {
  const { get, post, project } = setup();
  const { id: tableId } = await post(create);
  const version = (await get()).changeVersions[change.id];
  await post({ ...inspect, tableId, expectedChangeVersion: version });
  project.records[0] = { ...change, digest: 'b'.repeat(64) };
  const before = structuredClone(project);
  for (const expectedChangeVersion of [version, null, '', false]) {
    await assert.rejects(post({ ...inspect, tableId, expectedChangeVersion }), /版が一致しません/);
    assert.deepEqual(project, before);
  }
  const updated = (await get()).changeVersions[change.id];
  const result = await post({ ...inspect, tableId, expectedChangeVersion: updated });
  assert.equal(result.changeDigest, project.records[0].digest);
  assert.equal(project.security.results.length, 2);
  assert.doesNotMatch(JSON.stringify(project), /expectedChangeVersion|fake-marker|saveUser/);
});

test('同じ表の項目が変わったら検査履歴と関連を変更せず、再確認後だけ保存する', async () => {
  const { post, project } = setup();
  const { id: tableId, items } = await post(create);
  await post({ ...inspect, tableId, expectedItems: items });
  const changed = await post({ action: 'update', tableId, name: '認証', items: ['permission'] });
  const before = structuredClone(project);
  for (const expectedItems of [items, null, 'permission', [], ['permission', 'permission']]) {
    await assert.rejects(post({ ...inspect, tableId, expectedItems }), /確認項目が変更/);
    assert.deepEqual(project, before);
  }
  const result = await post({ ...inspect, tableId, expectedItems: changed.items });
  assert.equal(result.findings[0].item, 'permission');
  assert.equal(project.security.results.length, 2);
  assert.doesNotMatch(JSON.stringify(project), /fake-marker|console.error|saveUser/);
});

test('対象外のパスとメソッドでは保存先に触れない', async () => {
  assert.equal(await handle({ url, method: 'DELETE' }), undefined);
  assert.equal(await handle({ url: new URL('/', url), method: 'POST' }), undefined);
});

test('観点表を選んで検出し、編集・削除後も実行時の観点と仕様・変更案への関連を保持する', async () => {
  const { get, post, db, project } = setup();
  assert.deepEqual((await get()).tables, []);
  const { id: tableId } = await post(create);
  const first = await post({ ...inspect, tableId, extra: 'fake-marker-479' });
  assert.deepEqual(
    first.findings.map((f) => f.line),
    [5],
  );
  assert.deepEqual(first.specIds, change.specIds);
  assert.equal(first.changeDigest, change.digest);
  assert.equal((await get()).results[0].needsRecheck, false);
  project.records[0] = { ...change, digest: 'b'.repeat(64) };
  assert.equal((await get()).results[0].needsRecheck, true);
  assert.equal(project.records[1].id, first.id);
  assert.deepEqual(project.links, [{ fromId: change.id, toId: first.id, relation: 'security' }]);
  await post({ action: 'update', name: '権限', items: ['permission'], tableId });
  assert.equal((await get()).results[0].needsRecheck, true);
  const second = await post({ ...inspect, tableId });
  assert.deepEqual(
    second.findings.map((f) => f.line),
    [4],
  );
  assert.notEqual(first.id, second.id);
  await post({ action: 'delete', tableId });
  const state = await get();
  assert.deepEqual(state.tables, []);
  assert.ok(state.results.every((r) => r.needsRecheck));
  assert.deepEqual(
    state.results.map((r) => r.table.items),
    [['secretLog'], ['permission']],
  );
  assert.doesNotMatch(
    JSON.stringify([db, state, first, second]),
    /fake-marker|console.error|saveUser/,
  );
  db.activeProjectId = 'Q';
  assert.deepEqual((await get()).results, []);
  await assert.rejects(post(create), /プロジェクト/);
});

test('同じ差分を再提案しても旧案の履歴だけを再確認対象とし、新規検査を拒否する', async () => {
  const { get, post, project } = setup();
  const { id: tableId } = await post(create);
  const original = { ...change, taskId: 'TASK-1', status: 'proposed' };
  project.records[0] = original;
  const first = await post({ ...inspect, tableId });
  assert.deepEqual((await get()).results, [
    {
      ...first,
      needsRecheck: false,
      standing: 'found',
      latest: true,
      confirmable: true,
      unchecked: [],
      activeChangeId: 'CHANGE-1',
    },
  ]);

  const current = { ...original, id: 'CHANGE-2' };
  original.status = 'superseded';
  project.records.push(current);
  const before = structuredClone(project);
  await assert.rejects(post({ ...inspect, tableId }), /再提案/);
  assert.deepEqual(project, before);

  const second = await post({ ...inspect, tableId, changeId: current.id });
  assert.equal(second.changeId, current.id);
  assert.deepEqual(second.findings, first.findings);
  assert.deepEqual((await get()).results, [
    {
      ...first,
      needsRecheck: true,
      standing: 'covered',
      latest: false,
      confirmable: false,
      unchecked: [],
      activeChangeId: 'CHANGE-2',
    },
    {
      ...second,
      needsRecheck: false,
      standing: 'found',
      latest: true,
      confirmable: true,
      unchecked: [],
      activeChangeId: 'CHANGE-2',
    },
  ]);
});

test('無効な入力には元の値を含めず、未実施と候補ゼロを区別する', async () => {
  const { post, get } = setup();
  const { id: tableId } = await post(create);
  for (const body of [
    { ...create, items: ['constructor'] },
    { ...create, items: ['secretLog', 'secretLog'] },
    { ...inspect, tableId: 'bad' },
    { ...inspect, tableId, changeId: 'CHANGE-2' },
    { ...inspect, tableId, blocks: [{ code: 'fake-marker-479' }] },
  ]) {
    await assert.rejects(post(body), (e) => !e.message.includes('fake-marker'));
  }
  assert.deepEqual((await get()).results, []);
  await post({
    ...inspect,
    tableId,
    blocks: [{ ...inspect.blocks[0], code: 'console.info("ok");' }],
  });
  assert.deepEqual((await get()).results[0].findings, []);
});

// 検査の記録から、工程完了チェックと一覧の両方の数え方を確かめる。
function judged(items = ['secretLog'], base = setup()) {
  const { project, get, post } = base;
  const patch = 'diff --git a/auth.js b/auth.js\n+synthetic\n';
  const row = { ...change, taskId: 'TASK-1', status: 'proposed', approvals: [] };
  Object.assign(row, { patch, digest: digest(patch) });
  project.records[0] = row;
  const revise = (text) => Object.assign(row, { patch: text, digest: digest(text) });
  let tableId;
  async function scan(files, startLine = 1) {
    tableId ??= (await post({ ...create, items })).id;
    return post({
      ...inspect,
      tableId,
      blocks: Object.entries(files).map(([path, code]) => ({ path, startLine, code })),
    });
  }
  // 画面と同じく、表示した変更案、観点表、検査していないファイルを送る。
  async function confirm(id, edits) {
    const { results, tables, changeVersions } = await get();
    const shown = results.find((r) => r.id === id);
    return post({
      action: 'confirm',
      resultId: id,
      expectedChangeVersion: changeVersions[shown?.activeChangeId],
      expectedItems: tables.find((t) => t.id === shown?.table.id)?.items ?? null,
      acceptedUnchecked: shown?.unchecked,
      ...edits,
    });
  }
  async function counts() {
    const gate = scanned(project);
    const { results } = await get();
    const open = results.filter((r) => ['stale', 'found', 'carried'].includes(r.standing));
    // 工程完了チェックが挙げる記録と、画面が数える記録は常に同じになる。
    assert.deepEqual(
      gate.filter((e) => e.state !== '確認済み' && e.state !== '不足').map((e) => e.ids[1]),
      open.map((r) => r.id),
    );
    return gate.map((e) => e.state);
  }
  return { ...base, row, revise, scan, confirm, counts, table: () => tableId };
}
// 自動検査の根拠だけを返す。人の確認は別の行に1件だけあり、検査では変わらない。
function scanned(project) {
  const { evidence } = phaseGate(project).find((p) => p.phase === 'セキュリティ');
  const human = evidence.filter((e) => e.reason.startsWith('人の確認'));
  assert.deepEqual(
    human.map((e) => e.state),
    ['未確認'],
  );
  return evidence.filter((e) => !human.includes(e));
}
const leak = 'console.log({token:"synthetic"});';
const safe = 'const a = 1;';

test('別のファイルだけを検査しても、以前の指摘は工程完了チェックに残る', async () => {
  const { scan, project } = judged();
  const states = () => scanned(project).map((e) => e.state);
  await scan({ 'auth.js': leak });
  assert.deepEqual(states(), ['失敗']);
  await scan({ 'other.js': safe });
  assert.deepEqual(states(), ['失敗', '確認済み']);
  // 変更後の内容を検査して指摘が消えたら、以前の結果を判定から外す。
  await scan({ 'auth.js': safe });
  assert.deepEqual(states(), ['確認済み']);
});

test('一部だけの検査と失敗した検査では以前の指摘を外さず、すべて検査したら外す', async () => {
  const { scan, counts, project } = judged();
  await scan({ 'a.js': leak, 'b.js': leak });
  await scan({ 'a.js': safe });
  assert.deepEqual(await counts(), ['失敗', '確認済み']);
  // 指摘の行を含まない部分だけを検査する。
  await scan({ 'a.js': safe, 'b.js': safe }, 50);
  assert.deepEqual(await counts(), ['失敗', '確認済み']);
  const before = structuredClone(project);
  for (const files of [{ 'a.js': safe, 'b.js': '' }, { 'a.js': safe, '../b.js': safe }, {}])
    await assert.rejects(scan(files));
  assert.deepEqual(project, before);
  assert.deepEqual(await counts(), ['失敗', '確認済み']);
  const last = await scan({ 'a.js': safe, 'b.js': safe });
  assert.deepEqual(await counts(), ['確認済み']);
  assert.deepEqual(last.scanned[0], { path: 'a.js', startLine: 1, endLine: 1 });
});

test('版が変わった後は、以前のファイルを検査し直すまで要再確認が残る', async () => {
  const { scan, counts, revise, confirm } = judged();
  await scan({ 'auth.js': safe });
  revise('diff --git a/auth.js b/auth.js\n+next\n');
  assert.deepEqual(await counts(), ['古い結果']);
  await scan({ 'other.js': safe });
  assert.deepEqual(await counts(), ['古い結果', '確認済み']);
  // 版が違うと行番号を比べられないため、検査し直した後に人が確認する。
  await scan({ 'auth.js': safe });
  assert.deepEqual(await counts(), ['古い結果', '確認済み']);
  await confirm('SEC-2');
  assert.deepEqual(await counts(), ['確認済み', '確認済み']);
});

test('名前変更や削除で検査できないファイルは、今の版を検査した後に確認済みにできる', async () => {
  const { scan, counts, confirm, revise, get } = judged();
  const old = await scan({ 'auth.js': leak });
  revise('diff --git a/auth.js b/login.js\n+next\n');
  // 今の内容を検査しないまま、古い結果だけを確認済みにはできない。
  await assert.rejects(confirm(old.id), /現在の変更案を検査/);
  await scan({ 'login.js': safe });
  assert.deepEqual(await counts(), ['古い結果', '確認済み']);
  const version = (await get()).changeVersions[change.id];
  for (const bad of ['x', version.toUpperCase()])
    await assert.rejects(confirm(old.id, { expectedChangeVersion: bad }), /版が一致しません/);
  // 対象のファイルを検査していないことを、利用者が了承していなければ受け付けない。
  assert.deepEqual((await get()).results[0].unchecked, ['auth.js']);
  for (const acceptedUnchecked of [undefined, [], ['login.js']])
    await assert.rejects(confirm(old.id, { acceptedUnchecked }), /検査していないファイル/);
  for (const expectedItems of [undefined, null, ['permission']])
    await assert.rejects(confirm(old.id, { expectedItems }), /確認項目が変更/);
  await assert.rejects(confirm('SEC-none'), /見つかりません/);
  await confirm(old.id);
  assert.deepEqual(await counts(), ['確認済み', '確認済み']);
  await assert.rejects(confirm(old.id), /確認済みにできません/);
  // 内容が変われば、確認もやり直す。
  revise('diff --git a/auth.js b/login.js\n+third\n');
  assert.deepEqual(await counts(), ['古い結果', '古い結果']);
});

test('ファイルの記録がない以前の結果と、観点表を削除した結果も解消できる', async () => {
  const { scan, counts, confirm, project, post, table } = judged();
  const old = await scan({ 'auth.js': leak });
  delete project.security.results[0].scanned;
  delete project.security.results[0].changeDigest;
  await scan({ 'auth.js': safe });
  assert.deepEqual(await counts(), ['未確認', '確認済み']);
  await confirm(old.id);
  assert.deepEqual(await counts(), ['確認済み', '確認済み']);

  await post({ action: 'delete', tableId: table() });
  assert.deepEqual(await counts(), ['未確認', '古い結果']);
  const other = await post(create);
  await post({
    ...inspect,
    tableId: other.id,
    blocks: [{ path: 'auth.js', startLine: 1, code: safe }],
  });
  for (const { id } of project.security.results.slice(0, 2)) await confirm(id);
  assert.deepEqual(await counts(), ['確認済み', '確認済み', '確認済み']);
});

test('承認だけが進んだ場合は、検査結果と確認済みを維持する', async () => {
  const { scan, counts, confirm, row } = judged();
  const body = 'let x;\n' + leak;
  const file = 'diff --git a/a.js b/a.js';
  const header = file + '\n--- a/a.js\n+++ b/a.js\n';
  const patch = header + '@@ -1 +1,2 @@\n a\n+b\n@@ -20 +21 @@\n-x\n+y\n';
  const rest = header + '@@ -21 +21 @@\n-x\n+y\n';
  Object.assign(row, { patch, digest: digest(patch) });
  const first = await scan({ 'a.js': leak });
  await confirm(first.id);
  await scan({ 'b.js': body });
  await scan({ 'c.js': safe });
  const before = await counts();
  assert.deepEqual(before, ['確認済み', '失敗', '確認済み']);
  const approval = (text, range) => ({
    changeId: row.id,
    digest: digest(text),
    blocks: [{ file, range }],
  });
  row.approvals = [approval(patch, '@@ -1 +1,2 @@')];
  Object.assign(row, { patch: rest, digest: digest(rest) });
  assert.deepEqual(await counts(), before);
  row.approvals = [...row.approvals, approval(rest, '@@ -21 +21 @@')];
  row.status = 'applied';
  assert.deepEqual(await counts(), before);
  // 承認後に検査し直しても、以前の指摘を正しく外せる。
  await scan({ 'b.js': safe });
  assert.deepEqual(await counts(), before);
  await scan({ 'b.js': 'let x;\n' + safe });
  assert.deepEqual(await counts(), ['確認済み', '確認済み']);
});

const log = 'console.log(\n  token\n);';
const block = (path, code, startLine = 1) => ({ path, startLine, code });

test('同じコードを分けて検査しても、複数行にまたがる指摘は外れない', async () => {
  const { scan, counts, post, table } = judged();
  const again = (...blocks) => post({ ...inspect, tableId: table(), blocks });
  await scan({ 'a.js': log });
  assert.deepEqual(await counts(), ['失敗']);
  await again(block('a.js', '  token\n);', 2));
  assert.deepEqual(await counts(), ['失敗', '確認済み']);
  await again(block('a.js', 'console.log('), block('a.js', '  token\n);', 2));
  assert.deepEqual(await counts(), ['失敗', '確認済み']);
  await again(block('a.js', 'let x;\nlet y;\nlet z;'));
  assert.deepEqual(await counts(), ['確認済み']);
});

test('項目を増やした後の一部だけの検査では、要再確認を外さない', async () => {
  const { scan, counts, post, table, get } = judged();
  const code = 'let x;\n'.repeat(50) + 'deleteUser();\n';
  await scan({ 'a.js': code });
  const items = ['secretLog', 'permission'];
  await post({ action: 'update', tableId: table(), name: 'T', items });
  await scan({ 'a.js': 'let x;' });
  assert.deepEqual(await counts(), ['古い結果', '確認済み']);
  await scan({ 'a.js': code });
  assert.deepEqual(await counts(), ['失敗']);
  assert.equal((await get()).results[0].standing, 'covered');
});

test('差分が変わって行がずれたら、元の行の検査では指摘を外さない', async () => {
  const { scan, counts, revise, confirm } = judged();
  const old = await scan({ 'a.js': 'let x;\n'.repeat(4) + leak });
  revise('diff --git a/a.js b/a.js\n+moved\n');
  await scan({ 'a.js': 'let x;\n'.repeat(10) });
  assert.deepEqual(await counts(), ['古い結果', '確認済み']);
  await confirm(old.id);
  assert.deepEqual(await counts(), ['確認済み', '確認済み']);
});

for (const partial of [false, true])
  test(
    (partial ? '部分承認の残りを' : '同じ差分を') +
      '再提案しても、以前の指摘を新しい変更案に引き継ぎ、解消できる',
    async (t) => {
      const real = fixture(t);
      const { project, call, impact, propose, approval } = real;
      let seq = 0;
      const load = () => ({ ...real.tools, createId: (prefix) => prefix + '-' + ++seq });
      const base = {
        project,
        get: () => handle({ url, method: 'GET' }, load),
        post: (body) =>
          handle({ url, method: 'POST', body: { projectId: project.id, ...body } }, load),
      };
      await impact();
      const first = await call('propose', propose);
      const spare = project.records[0];
      const { counts, confirm, get, post } = judged(['secretLog'], base);
      project.records[0] = spare;
      const { id: tableId } = await post(create);
      const scan = (changeId, blocks) => post({ ...inspect, tableId, changeId, blocks });
      const old = await scan(first.id, [block('note.txt', leak), block('b.js', safe)]);
      const states = () => scanned(project).map((e) => e.state);
      assert.deepEqual(states(), ['失敗']);

      let again = propose;
      if (partial) {
        await call('apply', approval(first));
        await impact();
        const { patch } = project.records.find((r) => r.id === first.id);
        again = { ...propose, patch, annotations: propose.annotations.slice(1) };
      }
      const next = await call('propose', again);
      // 新しい変更案は未検査で、以前の指摘も残る。未検査のままでは確認済みにできない。
      assert.deepEqual(states(), ['不足', '失敗']);
      await assert.rejects(confirm(old.id), /現在の変更案を検査/);
      await scan(next.id, [block('other.js', safe)]);
      assert.deepEqual(states(), ['失敗', '確認済み']);
      assert.deepEqual(await counts(), ['失敗', '確認済み']);
      const [shown] = (await get()).results;
      assert.equal(shown.standing, 'carried');
      assert.equal(shown.latest, false);
      assert.equal(shown.activeChangeId, next.id);
      assert.deepEqual(shown.unchecked, ['note.txt']);

      await scan(next.id, [block('note.txt', safe)]);
      if (partial) {
        // 反映済みの部分にあった指摘は、行番号を比べられないため人が確認する。
        assert.deepEqual(await counts(), ['失敗', '確認済み']);
        assert.deepEqual((await get()).results[0].unchecked, []);
        await confirm(old.id);
        assert.deepEqual(await counts(), ['確認済み', '確認済み']);
      } else assert.deepEqual(await counts(), ['確認済み']);
    },
  );
