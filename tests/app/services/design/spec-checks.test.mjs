import test from 'node:test';
import assert from 'node:assert/strict';
import * as trace from '../../../../app/core/trace.mjs';
import { handle } from '../../../../app/server/design.mjs';
import { digest } from '../../../../app/core/patch.mjs';
import { checkOverview, specVersion } from '../../../../app/services/design/spec-checks.mjs';

function workspace() {
  const project = { id: 'P', name: '合成', records: [], links: [], documents: [], plans: [] };
  const db = { activeProjectId: 'P', selectionRevision: 1, projects: [project] };
  const storage = {
    readWithVersions: (_, fn) => fn(structuredClone(db)),
    updateProjects: (_, fn) => fn(db),
  };
  const url = new URL('http://localhost/api/design?projectId=P');
  const get = () => handle({ method: 'GET', url }, { storage });
  const post = (body) =>
    handle(
      { method: 'POST', url: new URL('/api/design', url), body: { projectId: 'P', ...body } },
      { storage, trace },
    );
  const state = (id) => get().designChecks.designs[id];
  const create = (type, title, sourceIds = [], extra = {}) =>
    post({ action: 'create', type, title, content: title + 'の本文', sourceIds, ...extra });
  const design = (title, sourceIds) =>
    create('DESIGN', title, sourceIds, { specVersions: get().designChecks.specs });
  const confirm = (id, shown = state(id)) =>
    post({
      action: 'confirmSpecs',
      id,
      version: shown.version,
      specs: Object.fromEntries(shown.specs.map((s) => [s.id, s.version])),
    });
  return { project, get, post, state, create, design, confirm };
}

test('仕様の本文が変わった設計書だけを要再確認にし、確認すると戻る', () => {
  const { project, post, state, create, design, confirm } = workspace();
  const a = create('SPEC', '受付');
  const b = create('SPEC', '配送');
  const first = design('受付画面', [a.id]);
  const other = design('配送画面', [b.id]);
  const both = design('共通画面', [a.id, b.id]);
  for (const doc of [first, other, both]) assert.equal(state(doc.id).state, 'ok');
  post({ action: 'update', id: a.id, title: '受付（改題）' });
  assert.equal(state(first.id).state, 'ok');
  post({ action: 'update', id: a.id, content: '受付の本文\n必須' });
  assert.equal(state(first.id).state, 'stale');
  assert.equal(state(other.id).state, 'ok');
  assert.deepEqual(
    state(both.id).specs.map((s) => [s.id, s.state]),
    [
      [a.id, 'stale'],
      [b.id, 'ok'],
    ],
  );
  const before = JSON.stringify(project.documents);
  confirm(first.id);
  assert.equal(JSON.stringify(project.documents), before);
  assert.equal(state(first.id).state, 'ok');
  assert.ok(Date.parse(state(first.id).specs[0].checkedAt));
  assert.equal(state(both.id).state, 'stale');
  // 改行コードだけの違いは、本文の変更として扱わない。
  post({ action: 'update', id: a.id, content: '受付の本文\r\n必須' });
  assert.equal(state(first.id).state, 'ok');
});

test('設計書を直しただけでは確認済みにせず、確認後の修正では要再確認に戻さない', () => {
  const { post, state, create, design, confirm } = workspace();
  const spec = create('SPEC', '受付');
  const doc = design('受付画面', [spec.id]);
  post({ action: 'update', id: spec.id, content: '改訂' });
  post({ action: 'update', id: doc.id, content: '見直した設計' });
  assert.equal(state(doc.id).state, 'stale');
  confirm(doc.id);
  post({ action: 'update', id: doc.id, content: '表記だけを直した設計' });
  assert.equal(state(doc.id).state, 'ok');
  // 元の本文へ戻すと、以前に確認した版と同じ内容になる。
  post({ action: 'update', id: spec.id, content: '再改訂' });
  post({ action: 'update', id: spec.id, content: '改訂' });
  assert.equal(state(doc.id).state, 'ok');
});

test('表示後に仕様か設計が変わった確認は受け付けず、何も保存しない', () => {
  const { project, post, state, create, design, confirm } = workspace();
  const spec = create('SPEC', '受付');
  const doc = design('受付画面', [spec.id]);
  post({ action: 'update', id: spec.id, content: '改訂' });
  assert.equal(state(doc.id).specs[0].missed, false);
  let shown = state(doc.id);
  post({ action: 'update', id: spec.id, content: '再改訂' });
  const saved = structuredClone(project);
  assert.throws(() => confirm(doc.id, shown), /変わりました/);
  assert.deepEqual(project, saved);
  // 差分で示せるのは直前の版だけのため、差分に出ない変更があることを返す。
  assert.equal(state(doc.id).specs[0].missed, true);
  shown = state(doc.id);
  post({ action: 'update', id: doc.id, content: '別の画面で直した設計' });
  assert.throws(() => confirm(doc.id, shown), /変わりました/);
  assert.throws(() => confirm(spec.id, shown), /設計書/);
  confirm(doc.id);
  assert.equal(state(doc.id).state, 'ok');
});

test('記録のない古い設計書は記録なしと示し、1回の確認で記録する', () => {
  const { project, get, state, create, confirm, post } = workspace();
  const spec = create('SPEC', '受付');
  const old = create('DESIGN', '古い設計', [spec.id]);
  assert.equal(project.designChecks, undefined);
  assert.equal(state(old.id).state, 'unrecorded');
  // 壊れた記録と別案件の記録も、確認済みとして扱わない。
  const version = get().designChecks.specs[spec.id];
  for (const row of [
    null,
    { projectId: 'P' },
    { projectId: 'P', specs: { [spec.id]: null } },
    { projectId: 'other', specs: { [spec.id]: { version } } },
  ]) {
    project.designChecks = { [old.id]: row };
    assert.equal(state(old.id).state, 'unrecorded');
    confirm(old.id);
    assert.equal(state(old.id).state, 'ok');
  }
  post({ action: 'delete', id: old.id });
  assert.deepEqual(project.designChecks, {});
});

test('本文のない旧仕様は理由を示して記録を断り、本文の保存後に記録できる', () => {
  const { project, post, state, create, confirm } = workspace();
  const spec = create('SPEC', '受付');
  const old = create('DESIGN', '古い設計', [spec.id]);
  project.documents[0].content = undefined;
  assert.equal(state(old.id).state, 'unrecorded');
  assert.throws(() => confirm(old.id), /仕様書の本文を保存/);
  project.documents[0].content = '';
  post({ action: 'update', id: spec.id, content: '本文' });
  confirm(old.id);
  assert.equal(state(old.id).state, 'ok');
});

test('出典の追加では表示していた版だけを記録し、付け直しても要再確認を消さない', () => {
  const { get, post, state, create, design } = workspace();
  const a = create('SPEC', '受付');
  const b = create('SPEC', '配送');
  const doc = design('画面', [a.id]);
  const shown = get().designChecks.specs;
  post({ action: 'update', id: b.id, content: '別の画面で改訂' });
  post({ action: 'update', id: doc.id, sourceIds: [a.id, b.id], specVersions: shown });
  assert.deepEqual(
    state(doc.id).specs.map((s) => s.state),
    ['ok', 'unrecorded'],
  );
  post({ action: 'update', id: a.id, content: '改訂' });
  for (const sourceIds of [[b.id], [a.id, b.id]])
    post({ action: 'update', id: doc.id, sourceIds, specVersions: get().designChecks.specs });
  assert.equal(state(doc.id).specs.find((s) => s.id === a.id).state, 'stale');
});

test('行末の空白と末尾の空行だけの違いは無視し、行頭の空白と文中の変更は見落とさない', () => {
  const { post, state, create, design, confirm } = workspace();
  const spec = create('SPEC', '受付');
  const body = '- 氏名\n  - 必須\n\n返却日';
  post({ action: 'update', id: spec.id, content: body });
  const doc = design('受付画面', [spec.id]);
  const after = (content) => {
    post({ action: 'update', id: spec.id, content });
    return state(doc.id).state;
  };
  for (const same of [
    body + '\n',
    body + ' ',
    body + '\n\n \t\n',
    '- 氏名  \n  - 必須\t\n　\n返却日',
    '- 氏名 \r\n  - 必須\r\n\r\n返却日\r\n',
  ])
    assert.equal(after(same), 'ok', JSON.stringify(same));
  for (const changed of [
    '- 氏名\n- 必須\n\n返却日',
    '- 氏名\n    - 必須\n\n返却日',
    '- 氏 名\n  - 必須\n\n返却日',
    '- 氏名\n  - 必須\n返却日',
    '- 氏名\n  - 必須\n\n\n返却日',
    '\n' + body,
    ' ' + body,
    '- 氏名\n  - 任意\n\n返却日',
  ]) {
    assert.equal(after(changed), 'stale', JSON.stringify(changed));
    assert.equal(after(body), 'ok');
  }
  // 空白だけの保存をはさんでも、差分に出ない変更があるとは示さない。
  after(body + '\n');
  after('- 氏名\n  - 任意');
  assert.equal(state(doc.id).specs[0].missed, false);
  confirm(doc.id);
  assert.equal(state(doc.id).state, 'ok');
});

test('以前の照合値は行末に空白がなければそのまま使え、違っても1回の確認で直る', () => {
  const { project, post, state, create, design, confirm } = workspace();
  const spec = create('SPEC', '受付');
  const doc = design('受付画面', [spec.id]);
  // 改行コードだけをそろえた、以前の照合値。
  const saved = (content) => {
    post({ action: 'update', id: spec.id, content });
    project.designChecks[doc.id].specs[spec.id].version = digest(content);
    return state(doc.id).state;
  };
  assert.equal(saved('氏名\n  返却日'), 'ok');
  assert.equal(saved('氏名\n返却日\n'), 'stale');
  confirm(doc.id);
  assert.equal(state(doc.id).state, 'ok');
});

test('途中に空行が非常に多い仕様書も、同じ照合値を短い時間で求める', () => {
  const content = '- 氏名' + '\n'.repeat(200000) + '返却日';
  const started = performance.now();
  const version = specVersion({ content: content + '\n\n' });
  // 空行の数の2乗で時間がかかると、この長さでは30秒を超える。
  assert.ok(performance.now() - started < 5000);
  assert.equal(version, digest(content));
  assert.equal(specVersion({ content: '\n \n\n' }), digest(''));
});

test('要再確認には確認した版の番号と本文の有無を付け、削除した仕様書はIDでなく言葉で示す', () => {
  const { project, post, state, create, design, confirm } = workspace();
  const spec = create('SPEC', '受付');
  const doc = design('受付画面', [spec.id]);
  const before = specVersion(spec);
  assert.equal('confirmed' in state(doc.id).specs[0], false);
  post({ action: 'update', id: spec.id, content: '一' });
  // 過去の版を読めなければ、本文は残っていないものとして扱う。
  const missing = { digest: before, no: null, kept: false };
  assert.deepEqual(state(doc.id).specs[0].confirmed, missing);
  const asked = [];
  const find = (...args) => (asked.push(args), { no: 3, body: '' });
  const [shown] = checkOverview(project, find).designs[doc.id].specs;
  assert.deepEqual(shown.confirmed, { digest: before, no: 3, kept: true });
  assert.deepEqual(asked, [[spec.id, before, shown.checkedAt]]);
  confirm(doc.id);
  assert.equal('confirmed' in state(doc.id).specs[0], false);
  project.documents = project.documents.filter((d) => d.id !== spec.id);
  for (const row of state(doc.id).history) assert.deepEqual(row.specs, ['削除した仕様書']);
});
