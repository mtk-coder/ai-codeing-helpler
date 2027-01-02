import { test } from 'node:test';
import assert from 'node:assert/strict';
import { textVersion } from '../../../../app/core/version.mjs';
import { readUnits } from '../../../../app/services/design/requirement-rows.mjs';
import * as trace from '../../../../app/core/trace.mjs';
import { saveDocument } from '../../../../app/server/design.mjs';
import {
  candidateLimit,
  editRequirements,
  overview,
  textLimit,
} from '../../../../app/services/design/requirements.mjs';

function prepare(content = '- 備品を登録できる\n- 備品を検索できる\n- 返却期限は14日とする\n') {
  const project = { id: 'PROJECT-a', records: [], links: [] };
  const db = { displayName: '田中', projects: [project], activeProjectId: project.id };
  const save = (body) => saveDocument(project, body, trace, db);
  const spec = save({ action: 'create', type: 'SPEC', title: '貸出の仕様', content });
  const view = (specId = spec.id) => overview(db, project, specId);
  const act = (action, body, specId = spec.id) =>
    editRequirements(db, project, { specId, shown: view(specId).shown, action, ...body });
  const write = (text, id = spec.id) => save({ action: 'update', id, content: text });
  const keys = (...texts) =>
    texts.map((text) => view().candidates.find((row) => row.text === text)?.key ?? text);
  const confirmAll = (specId) =>
    act('confirm', { confirm: view(specId).candidates.map((row) => row.key), exclude: [] }, specId);
  const states = (specId) =>
    view(specId).confirmed.map(({ number, text, state }) => [number, text, state]);
  const candidates = (specId) => view(specId).candidates.map((row) => row.text);
  return { project, db, spec, save, view, act, write, keys, confirmAll, states, candidates };
}

test('候補は保存せず、まとめて確定すると番号・日時・名前を残す', () => {
  const { project, view, act, keys, states, candidates } = prepare();
  assert.deepEqual(
    view().candidates.map(({ text, lines }) => [text, lines]),
    [
      ['備品を登録できる', [1]],
      ['備品を検索できる', [2]],
      ['返却期限は14日とする', [3]],
    ],
  );
  assert.equal(project.requirements, undefined, '表示だけでは保存しない');
  const [first, second, third] = view().candidates.map((row) => row.key);
  act('confirm', { confirm: [third, first], exclude: [second] });
  assert.deepEqual(states(), [
    ['R-1', '備品を登録できる', 'same'],
    ['R-2', '返却期限は14日とする', 'same'],
  ]);
  assert.deepEqual(candidates(), []);
  assert.deepEqual(
    view().excluded.map((row) => [row.text, row.present]),
    [['備品を検索できる', true]],
  );
  const [row] = project.requirements;
  assert.match(row.id, /^REQ-[0-9a-f-]{36}$/);
  assert.match(row.history[0].at, /^\d{4}-\d\d-\d\dT/);
  assert.deepEqual([row.history[0].action, row.history[0].name], ['confirm', '田中']);
  assert.deepEqual(keys('備品を登録できる'), ['備品を登録できる']);
});

test('行が動く、記号や空白だけが変わる、同じ文が増えるだけでは確認を求めない', () => {
  const { write, confirmAll, states, view, candidates } = prepare();
  confirmAll();
  write(
    '# 追加\r\n\r\n* 返却期限は14日とする  \r\n1. 備品を検索できる\r\n\r\n- [ ] 備品を登録できる\r\n- 備品を登録できる\r\n',
  );
  assert.ok(states().every(([, , state]) => state === 'same'));
  assert.deepEqual(candidates(), []);
  assert.deepEqual(view().confirmed.find((row) => row.number === 'R-1').lines, [6, 7]);
  assert.equal(view().specs[0].review, 0);
});

test('番号のない行の文が変わっても自動では結ばず、近い候補を先頭に出して人が引き継ぐ', () => {
  const { write, confirmAll, states, view, act, project, candidates } = prepare();
  confirmAll();
  const ids = project.requirements.map((row) => row.id);
  write('- 延滞は翌日に通知する\n- 備品を登録できる\n- 備品を検索できる\n- 返却期限は7日とする\n');
  assert.deepEqual(states()[2], ['R-3', '返却期限は14日とする', 'missing']);
  assert.deepEqual(candidates(), ['延滞は翌日に通知する', '返却期限は7日とする']);
  const row = view().confirmed[2];
  const near = view().candidates.find(({ key }) => key === row.near[0]);
  assert.equal(near.text, '返却期限は7日とする');
  act('carry', { id: row.id, key: near.key });
  assert.deepEqual(states()[2], ['R-3', '返却期限は7日とする', 'same']);
  assert.deepEqual(
    project.requirements.map((r) => r.id),
    ids,
    'ID と番号は変えない',
  );
  assert.deepEqual(
    project.requirements[2].history.map((r) => r.action),
    ['confirm', 'carry'],
  );
  assert.deepEqual(candidates(), ['延滞は翌日に通知する']);
});

test('番号がある行は、文が変わると同じ要件のまま確認を求め、確定し直せる', () => {
  const { write, confirmAll, states, view, act } = prepare(
    '- REQ-01 貸し出せる\n- REQ-02 返せる\n',
  );
  confirmAll();
  assert.deepEqual(
    states().map(([number]) => number),
    ['REQ-01', 'REQ-02'],
  );
  write('- REQ-02 返せる\n- REQ-01 延滞がなければ貸し出せる\n');
  const row = view().confirmed[0];
  assert.deepEqual([row.state, row.text], ['changed', 'REQ-01 貸し出せる']);
  assert.deepEqual([row.now.text, row.now.lines], ['REQ-01 延滞がなければ貸し出せる', [2]]);
  assert.deepEqual(view().candidates, [], '同じ要件の文を、新しい候補として二重に出さない');
  assert.equal(states()[1][2], 'same');
  act('carry', { id: row.id, key: row.now.key });
  assert.deepEqual(states()[0], ['REQ-01', 'REQ-01 延滞がなければ貸し出せる', 'same']);
});

test('仕様書の番号を書き換えても、引き継げば ID と画面の番号が残る', () => {
  const { write, confirmAll, view, act, states } = prepare('- REQ-01 貸し出せる\n');
  confirmAll();
  write('- REQ-09 貸し出せる\n');
  const [row] = view().confirmed;
  assert.equal(row.state, 'missing');
  act('carry', { id: row.id, key: view().candidates[0].key });
  assert.deepEqual(states(), [['REQ-01', 'REQ-09 貸し出せる', 'same']]);
  assert.equal(view().confirmed[0].code, 'REQ-09');
});

test('行が消えた要件は残り、取り下げと取り下げのやり直しができる。番号は再利用しない', () => {
  const { write, confirmAll, states, view, act, candidates } = prepare();
  confirmAll();
  write('- 備品を検索できる\n- 返却期限は14日とする\n');
  const row = view().confirmed[0];
  assert.equal(row.state, 'missing');
  act('withdraw', { id: row.id });
  assert.deepEqual(
    view().withdrawn.map(({ number, text, present }) => [number, text, present]),
    [['R-1', '備品を登録できる', false]],
  );
  write('- 備品を検索できる\n- 返却期限は14日とする\n- 新しい要件\n');
  confirmAll();
  assert.equal(states().at(-1)[0], 'R-4');
  // 取り下げた文が戻っても、候補に二重に出さない。
  write('- 備品を登録できる\n- 備品を検索できる\n- 返却期限は14日とする\n- 新しい要件\n');
  assert.deepEqual(candidates(), []);
  assert.equal(view().withdrawn[0].present, true);
  act('restore', { id: row.id });
  assert.deepEqual(states()[0], ['R-1', '備品を登録できる', 'same']);
  assert.deepEqual(
    view().confirmed[0].history.map((r) => r.action),
    ['restore', 'withdraw', 'confirm'],
  );
});

test('対象外は、行が動いても再び候補に出ない。文が変わると出て、候補にも戻せる', () => {
  const { write, view, act, candidates, keys } = prepare('- 貸し出せる\n- 以下は参考資料を参照\n');
  act('confirm', { confirm: keys('貸し出せる'), exclude: keys('以下は参考資料を参照') });
  write('# 先頭\n\n以下は参考資料を参照\n\n- 貸し出せる\n');
  assert.deepEqual(candidates(), []);
  write('- 貸し出せる\n');
  assert.equal(view().excluded[0].present, false);
  write('- 以下は参考資料を参照\n- 貸し出せる\n');
  assert.deepEqual(candidates(), []);
  write('- 以下は別紙を参照\n- 貸し出せる\n');
  assert.deepEqual(candidates(), ['以下は別紙を参照']);
  write('- 以下は参考資料を参照\n- 貸し出せる\n');
  act('restore', { id: view().excluded[0].id });
  assert.deepEqual(candidates(), ['以下は参考資料を参照']);
  assert.deepEqual(view().excluded, []);
});

test('番号が重複した行はどちらも候補に出し、片方だけを推測で結ばない', () => {
  const { write, confirmAll, view, states, candidates } = prepare(
    '- REQ-01 貸し出せる\n- REQ-01 返せる\n- REQ-01 貸し出せる\n',
  );
  assert.deepEqual(
    view().candidates.map(({ text, lines, duplicate }) => [text, lines, duplicate]),
    [
      ['REQ-01 貸し出せる', [1, 3], true],
      ['REQ-01 返せる', [2], true],
    ],
  );
  confirmAll();
  assert.deepEqual(
    states().map(([number]) => number),
    ['REQ-01', 'R-1'],
  );
  write('- REQ-01 予約できる\n- REQ-01 延長できる\n');
  assert.deepEqual(
    states().map(([, , state]) => state),
    ['missing', 'missing'],
  );
  assert.deepEqual(candidates(), ['REQ-01 予約できる', 'REQ-01 延長できる']);
  write('- REQ-01 貸し出せる\n- REQ-01 延長できる\n');
  assert.deepEqual(
    states().map(([, , state]) => state),
    ['same', 'changed'],
  );
});

test('連番は、仕様書と別の仕様書にある番号、取り下げた番号を飛ばす', () => {
  const { save, confirmAll, states, view, act } = prepare(
    '- 貸し出せる\n- R-1 返せる\n- r-2 延長できる\n',
  );
  const other = save({
    action: 'create',
    type: 'SPEC',
    title: '別',
    content: '- R-3 探せる\n- 並べる\n',
  });
  confirmAll();
  assert.deepEqual(
    states().map(([number]) => number),
    ['R-4', 'R-1', 'r-2'],
  );
  act('withdraw', { id: view().confirmed[1].id });
  confirmAll(other.id);
  assert.deepEqual(
    states(other.id).map(([number]) => number),
    ['R-3', 'R-5'],
  );
});

test('取り下げた番号の行を別の文にすると候補に出るが、番号は引き継がない', () => {
  const { write, confirmAll, view, act, states } = prepare('- REQ-01 貸し出せる\n');
  confirmAll();
  act('withdraw', { id: view().confirmed[0].id });
  write('- REQ-01 予約できる\n');
  confirmAll();
  assert.deepEqual(states(), [['R-1', 'REQ-01 予約できる', 'same']]);
  assert.equal(view().withdrawn[0].number, 'REQ-01');
});

test('Excel の表は、セル内の改行を1件にまとめ、行番号の列だけの変化を無視する', () => {
  const sheet = (rows) =>
    ['No\t機能\t内容', ...rows.map((row, i) => i + 1 + '\t' + row)].join('\n');
  const { write, confirmAll, view, states, candidates } = prepare(
    sheet(['貸出\t"登録できる\n""必須""を確かめる"', '返却\t期限は14日']),
  );
  assert.deepEqual(
    view().candidates.map(({ text, lines }) => [text, lines]),
    [
      ['貸出 / 登録できる\n"必須"を確かめる', [2]],
      ['返却 / 期限は14日', [4]],
    ],
  );
  confirmAll();
  write(
    sheet(['予約\t取り置きできる', '貸出\t"登録できる\r\n""必須""を確かめる"', '返却\t期限は14日']),
  );
  assert.ok(states().every(([, , state]) => state === 'same'));
  assert.deepEqual(candidates(), ['予約 / 取り置きできる']);
  write(sheet(['貸出\t"登録できる\n""必須""を確かめる"', '返却\t期限は7日']));
  assert.deepEqual(
    states().map(([, , state]) => state),
    ['same', 'missing'],
  );
});

test('行番号の列と分からない数字の変化は、文の変更として確認を求める', () => {
  for (const table of [
    (n) => '| 日数 | 内容 |\n|---|---|\n| ' + n + ' | 返却の期限 |\n',
    (n) =>
      '| No | 内容 |\n|---|---|\n| 1 | 貸出 |\n\n| 日数 | 内容 |\n|---|---|\n| ' +
      n +
      ' | 返却の期限 |\n',
    (n) => '| No | 内容 |\n|---|---|\n| 1 | ' + n + ' |\n',
    (n) => '| ID | 内容 |\n|---|---|\n| ' + n + ' | 返却の期限 |\n',
  ]) {
    const { write, confirmAll, states } = prepare(table(14));
    confirmAll();
    write(table(7));
    assert.equal(states().at(-1)[2], 'missing');
  }
});

test('候補は2,000件ずつ扱い、10,000行を超えた行の要件も失わない', () => {
  const lines = Array.from({ length: candidateLimit + 5 }, (_, i) => '- 要件その' + i);
  const { write, view, act, confirmAll, states } = prepare(lines.join('\n'));
  assert.equal(view().candidates.length, candidateLimit);
  assert.equal(view().rest, 5);
  assert.equal(view().specs[0].candidates, candidateLimit + 5);
  confirmAll();
  assert.equal(view().candidates.length, 5);
  assert.equal(view().rest, 0);
  act('confirm', { confirm: [], exclude: view().candidates.map((row) => row.key) });
  write('\n'.repeat(12000) + lines.join('\n'));
  assert.equal(states().length, candidateLimit);
  assert.ok(states().every(([, , state]) => state === 'same'));
  assert.equal(view().candidates.length, 0);
});

test('長い文は省いて残し、省いた部分の変更も見つける', () => {
  const long = '長'.repeat(textLimit + 10);
  const { write, confirmAll, view, states } = prepare('- ' + long + 'A\n');
  confirmAll();
  assert.equal(view().confirmed[0].text, '長'.repeat(textLimit) + '…');
  write('- ' + long + 'B\n');
  assert.equal(states()[0][2], 'missing');
});

test('仕様書を全部書き換えても、削除しても、確定した要件と文を残す', () => {
  const { project, write, confirmAll, states, view, act, save, spec } = prepare();
  confirmAll();
  write('まったく別の内容\n');
  assert.deepEqual(
    states().map(([number, text, state]) => [number, text, state]),
    [
      ['R-1', '備品を登録できる', 'missing'],
      ['R-2', '備品を検索できる', 'missing'],
      ['R-3', '返却期限は14日とする', 'missing'],
    ],
  );
  project.tasks = [];
  for (const plan of project.plans)
    project.records = project.records.filter(
      (row) => row.id !== plan.id && !row.id.startsWith('STEP-') && !row.id.startsWith('TASK-'),
    );
  project.plans = [];
  project.links = [];
  save({ action: 'delete', id: spec.id });
  assert.deepEqual(
    view().specs.map(({ id, title, deleted, review }) => [id, title, deleted, review]),
    [[spec.id, '貸出の仕様', true, 3]],
  );
  assert.equal(states()[0][2], 'missing');
  act('withdraw', { id: view().confirmed[0].id });
  assert.equal(view().withdrawn.length, 1);
  assert.equal(overview({}, project, undefined).specId, spec.id);
});

test('取り下げた要件の文だけを消せる。番号と記録は残り、文が戻っても候補に出ない', () => {
  const { project, confirmAll, view, act, candidates, write } = prepare(
    '- 合言葉は synthetic-value\n',
  );
  confirmAll();
  const { id } = view().confirmed[0];
  assert.throws(() => act('erase', { id }), /選び直して/);
  act('withdraw', { id });
  act('erase', { id });
  assert.ok(!JSON.stringify(project.requirements).includes('synthetic-value'));
  assert.deepEqual([view().withdrawn[0].number, view().withdrawn[0].text], ['R-1', null]);
  assert.deepEqual(candidates(), []);
  // 同じ文が仕様書に残っていれば、その文で要件に戻せる。なければ断る。
  const { digest } = project.requirements[0];
  write('- 別の文\n');
  assert.throws(() => act('restore', { id }), /同じ文が仕様書にあるとき/);
  write('- 別の文\n- 合言葉は synthetic-value\n');
  act('restore', { id });
  const [row] = view().confirmed;
  assert.deepEqual(
    [row.id, row.number, row.text, row.state],
    [id, 'R-1', '合言葉は synthetic-value', 'same'],
  );
  assert.equal(project.requirements[0].digest, digest);
});

test('表示した後に仕様書か要件が変わると保存せず、行が動いただけなら保存する', () => {
  const { db, project, spec, view, write } = prepare();
  const { shown, candidates } = view();
  const send = (body) =>
    editRequirements(db, project, { specId: spec.id, shown, action: 'confirm', ...body });
  const confirm = [candidates[0].key];
  write('- 備品を登録できる\n- 変えた\n');
  assert.throws(() => send({ confirm, exclude: [] }), /表示した後に/);
  write('\n\n- 備品を登録できる\n- 備品を検索できる\n- 返却期限は14日とする\n');
  send({ confirm, exclude: [] });
  // 応答を受け取れずに送り直しても、二重に確定しない。
  assert.throws(() => send({ confirm, exclude: [] }), /表示した後に/);
  assert.equal(project.requirements.length, 1);
});

test('不正な入力では何も変えない', () => {
  const { view, act, project, confirmAll } = prepare();
  const [a, b] = view().candidates.map((row) => row.key);
  for (const body of [
    {},
    { confirm: [], exclude: [] },
    { confirm: [a, a], exclude: [] },
    { confirm: [a], exclude: [a] },
    { confirm: ['知らない'], exclude: [] },
    { confirm: a, exclude: [] },
  ])
    assert.throws(() => act('confirm', body), /選び直して/);
  assert.equal(project.requirements, undefined);
  confirmAll();
  const before = structuredClone(project.requirements);
  const { id } = view().confirmed[0];
  for (const [action, body] of [
    ['carry', { id, key: b }],
    ['carry', { id: 'REQ-x', key: a }],
    ['restore', { id }],
    ['withdraw', {}],
    ['constructor', { id }],
  ])
    assert.throws(() => act(action, body));
  assert.throws(() => act('withdraw', { id }, 'SPEC-none'), /仕様書が見つかりません/);
  assert.deepEqual(project.requirements, before);
});

test('読めない記録は消さずに残して件数を示し、その番号も再利用しない', () => {
  const { project, view, confirmAll, states } = prepare('- 貸し出せる\n');
  const broken = [null, { id: 'REQ-x', number: 'R-1' }, { id: 3 }];
  project.requirements = structuredClone(broken);
  assert.equal(view().unreadable, 3);
  confirmAll();
  assert.deepEqual(project.requirements.slice(0, 3), broken);
  assert.equal(states()[0][0], 'R-2');
  project.requirements = { future: true };
  confirmAll();
  assert.deepEqual(project.requirements[0], { future: true });
  assert.equal(view().confirmed.length, 1);
});

test('後のアプリが足した欄を、操作しても残す', () => {
  const { project, view, confirmAll, act } = prepare();
  confirmAll();
  project.requirements[0].priority = 'high';
  act('withdraw', { id: view().confirmed[0].id });
  assert.equal(project.requirements[0].priority, 'high');
});

test('本文を読めない仕様書では、要件を消えた扱いにせず操作を断る', () => {
  const { project, view, confirmAll, act } = prepare();
  confirmAll();
  delete project.documents[0].content;
  assert.equal(view().readable, false);
  assert.ok(view().confirmed.every((row) => row.state === 'unknown'));
  assert.equal(view().specs[0].review, 0);
  assert.throws(() => act('withdraw', { id: view().confirmed[0].id }), /本文を読めない/);
});

test('確定しても、資料・タスク・索引を変えない', () => {
  const { project, confirmAll } = prepare();
  const before = structuredClone(project);
  confirmAll();
  const { requirements, ...rest } = project;
  assert.equal(requirements.length, 3);
  assert.deepEqual(rest, before);
});

test('番号の振り直しでは、番号を除いた文が同じ行を示し、番号が同じ行を正しい引き継ぎ先とみなさない', () => {
  const { write, confirmAll, view, act, states, candidates } = prepare(
    'REQ-01 検索できる\nREQ-02 登録できる\nREQ-03 削除できる\n',
  );
  confirmAll();
  const ids = view().confirmed.map(({ id }) => id);
  write('REQ-01 検索できる\nREQ-02 ログインできる\nREQ-03 登録できる\nREQ-04 削除できる\n');
  const [, second, third] = view().confirmed;
  assert.deepEqual(
    [second, third].map((row) => [row.state, row.now.text, row.twins.map(({ text }) => text)]),
    [
      ['changed', 'REQ-02 ログインできる', ['REQ-03 登録できる']],
      ['changed', 'REQ-03 登録できる', ['REQ-04 削除できる']],
    ],
  );
  assert.equal(third.owner, 'REQ-02', '今の文が、別の要件の文と同じことを示す');
  assert.deepEqual(
    view().held.map(({ text, number }) => [text, number]),
    [
      ['REQ-02 ログインできる', 'REQ-02'],
      ['REQ-03 登録できる', 'REQ-03'],
    ],
  );
  const { key } = second.twins[0];
  act('carry', { id: ids[1], key });
  assert.throws(() => act('carry', { id: ids[2], key }), /選び直して/, '2件で同じ行を引き継がない');
  act('carry', { id: ids[2], key: view().confirmed[2].twins[0].key });
  assert.deepEqual(states(), [
    ['REQ-01', 'REQ-01 検索できる', 'same'],
    ['REQ-02', 'REQ-03 登録できる', 'same'],
    ['REQ-03', 'REQ-04 削除できる', 'same'],
  ]);
  assert.deepEqual(candidates(), ['REQ-02 ログインできる']);
  assert.deepEqual(
    view().confirmed.map(({ id }) => id),
    ids,
  );
});

test('番号を入れ替えた2件も、取り下げずにそれぞれの文へ引き継げる', () => {
  const { write, confirmAll, view, act, states } = prepare(
    'REQ-01 検索できる\nREQ-02 登録できる\n',
  );
  confirmAll();
  write('REQ-01 登録できる\nREQ-02 検索できる\n');
  for (const i of [0, 1]) {
    const row = view().confirmed[i];
    assert.equal(row.twins.length, 1);
    act('carry', { id: row.id, key: row.twins[0].key });
  }
  assert.deepEqual(states(), [
    ['REQ-01', 'REQ-02 検索できる', 'same'],
    ['REQ-02', 'REQ-01 登録できる', 'same'],
  ]);
});

test('文だけを直した要件と、番号だけを直した要件の引き継ぎ先も示す', () => {
  const { write, confirmAll, view } = prepare('REQ-01 検索できる\n1.1 登録できる\n');
  confirmAll();
  write('REQ-01 すぐ検索できる\n2.1 登録できる\n');
  const [first, second] = view().confirmed;
  assert.deepEqual([first.state, first.twins, first.owner], ['changed', [], null]);
  assert.deepEqual(
    [second.state, second.twins.map(({ text }) => text)],
    ['missing', ['2.1 登録できる']],
  );
});

test('表の番号だけが変わると、文は同じまま番号の変更として確認を求める', () => {
  const table = (...rows) => ['| 番号 | 要件 |', '|---|---|', ...rows].join('\n');
  const { write, confirmAll, view, act, project } = prepare(
    table('| 101 | 検索できる |', '| 102 | 登録できる |'),
  );
  assert.deepEqual(
    view().candidates.map(({ text, marks }) => [text, marks]),
    [
      ['検索できる', ['101']],
      ['登録できる', ['102']],
    ],
  );
  confirmAll();
  assert.deepEqual(project.requirements[0].marks, [{ value: '101', from: 101 }]);
  const states = () => view().confirmed.map((r) => [r.state, r.marks, r.nowMarks]);
  write(table('| 201 | 検索できる |', '| 102 | 登録できる |'));
  assert.deepEqual(states(), [
    ['renumbered', ['101'], ['201']],
    ['same', ['102'], null],
  ]);
  assert.equal(view().specs[0].review, 1);
  write(table('| 102 | 検索できる |', '| 101 | 登録できる |'));
  assert.deepEqual(
    states().map(([state]) => state),
    ['renumbered', 'renumbered'],
  );
  const ids = view().confirmed.map(({ id }) => id);
  assert.throws(() => act('renumber', { ids: [ids[0], 'REQ-x'] }), /選び直して/);
  assert.throws(() => act('renumber', {}), /選び直して/);
  act('renumber', { ids });
  assert.deepEqual(states(), [
    ['same', ['102'], null],
    ['same', ['101'], null],
  ]);
  assert.deepEqual(project.requirements[0].history.at(-1).before.marks, [
    { value: '101', from: 101 },
  ]);
  assert.throws(() => act('renumber', { ids }), /選び直して/);
});

test('1からの連番がずれただけなら確認を求めない。101から始まる番号は確認を求める', () => {
  const body = Array.from({ length: 300 }, (_, i) => '要件その' + i);
  const shifted = (first) => {
    const table = (rows) =>
      ['No\t内容', ...rows.map((text, i) => first + i + '\t' + text)].join('\n');
    const made = prepare(table(body));
    made.confirmAll();
    made.write(table(['先頭に足す', ...body.slice(0, 100), '途中に足す', ...body.slice(100)]));
    assert.equal(made.view().candidates.length, 2);
    return made;
  };
  const { view } = shifted(1);
  assert.equal(view().specs[0].review, 0);
  const row = view().confirmed[0];
  assert.deepEqual([row.state, row.marks, row.nowMarks], ['same', ['1'], ['2']]);
  const real = shifted(101);
  const { confirmed } = real.view();
  assert.ok(confirmed.every(({ state }) => state === 'renumbered'));
  real.act('renumber', { ids: confirmed.map(({ id }) => id) });
  assert.equal(real.view().specs[0].review, 0);
});

test('前の表から続く連番も、前の表に行を足したずれとして扱う', () => {
  const two = (a, b) => {
    let n = 0;
    const table = (rows) => ['| No | 内容 |', '|---|---|', ...rows.map((x) => `| ${++n} | ${x} |`)];
    return [...table(a), '', '続き', '', ...table(b)].join('\n');
  };
  const { write, confirmAll, view } = prepare(two(['a1', 'a2'], ['b1', 'b2']));
  confirmAll();
  write(two(['a0', 'a1', 'a2'], ['b1', 'b2']));
  const state = (text) => view().confirmed.find((row) => row.text === text)?.state;
  assert.deepEqual(['a1', 'a2', 'b1', 'b2', '続き'].map(state), Array(5).fill('same'));
});

test('表示した後に表の番号が変わると保存せず、連番がずれただけなら保存する', () => {
  const { db, project, spec, view, write } = prepare('No\t内容\n101\t検索できる\n');
  const send = (shown) =>
    editRequirements(db, project, {
      specId: spec.id,
      shown,
      action: 'confirm',
      confirm: [view().candidates[0].key],
      exclude: [],
    });
  let { shown } = view();
  write('No\t内容\n201\t検索できる\n');
  assert.throws(() => send(shown), /表示した後に/);
  write('No\t内容\n1\t登録できる\n2\t検索できる\n');
  ({ shown } = view());
  write('No\t内容\n1\t検索できる\n2\t登録できる\n');
  send(shown);
});

test('引き継ぐ前の文と、確定・引き継ぎの時の仕様書の照合値を残す。文を消すと前の文も消える', () => {
  const { project, write, confirmAll, view, act } = prepare('REQ-01 合言葉は old-value\n');
  const old = textVersion(project.documents[0].content);
  confirmAll();
  const { id } = view().confirmed[0];
  const from = project.requirements[0].digest;
  write('REQ-01 合言葉は new-value\n');
  act('carry', { id, key: view().confirmed[0].now.key });
  const [first, second] = project.requirements[0].history;
  assert.deepEqual([first.spec, first.digest], [old, from]);
  assert.equal(second.spec, textVersion(project.documents[0].content));
  assert.equal(second.digest, project.requirements[0].digest);
  assert.deepEqual(second.before, {
    text: 'REQ-01 合言葉は old-value',
    digest: from,
    code: 'REQ-01',
    marks: [],
  });
  assert.equal(view().confirmed[0].history[0].before, 'REQ-01 合言葉は old-value');
  act('withdraw', { id });
  act('erase', { id });
  assert.ok(!/old-value|new-value/.test(JSON.stringify(project.requirements)));
  assert.equal(view().withdrawn[0].history.find(({ action }) => action === 'carry').before, null);
});

test('全部を書き換えても、同じ位置の候補を近い順に出す', () => {
  const text = (word) => Array.from({ length: 300 }, (_, i) => '- ' + word + i).join('\n');
  const { write, view, confirmAll } = prepare(text('要件'));
  confirmAll();
  write(text('変更'));
  const { confirmed, candidates } = view();
  const near = (i) => confirmed[i].near.map((key) => candidates.findIndex((r) => r.key === key));
  assert.deepEqual(near(0), [0, 1, 2, 3, 4]);
  assert.deepEqual(near(10), [10, 9, 11, 8, 12]);
  assert.deepEqual(near(299), [299, 298, 297, 296, 295]);
});

test('先に別の要件として確定しても、取り下げれば正しい行へ引き継げる。誤って引き継いだ後も直せる', () => {
  const { write, confirmAll, view, act, states, project } = prepare('REQ-1 検索\nREQ-2 登録\n');
  confirmAll();
  const old = view().confirmed[1].id;
  write('REQ-1 検索\nREQ-2 新規\nREQ-3 登録\n');
  assert.equal(view().candidates[0].twinOf, 'REQ-2');
  confirmAll();
  const find = (id) => view().confirmed.find((row) => row.id === id);
  assert.deepEqual([find(old).rival, find(old).doubt], ['REQ-3', true]);
  const made = view().confirmed.find(({ number }) => number === 'REQ-3');
  const { digest: key } = project.requirements.find(({ id }) => id === made.id);
  assert.throws(() => act('carry', { id: old, key }), /選び直して/, '2件で同じ行を持たない');
  // 誤った行へ引き継いでから気付いた場合。
  act('carry', { id: old, key: find(old).now.key });
  act('withdraw', { id: made.id });
  act('erase', { id: made.id });
  act('carry', { id: old, key });
  assert.deepEqual(states(), [
    ['REQ-1', 'REQ-1 検索', 'same'],
    ['REQ-2', 'REQ-3 登録', 'same'],
  ]);
  assert.deepEqual(
    view().candidates.map(({ text }) => text),
    ['REQ-2 新規'],
  );
  assert.equal(view().withdrawn[0].takenBy, 'REQ-2');
  assert.throws(() => act('restore', { id: made.id }), /REQ-2の要件の文です/);
  act('carry', { id: made.id, key: view().candidates[0].key });
  assert.equal(find(made.id).text, 'REQ-2 新規');
});

test('対象外にした行へ引き継ぐと、その対象外の記録を残さない', () => {
  const { write, view, act, confirmAll, project } = prepare('- a\n');
  confirmAll();
  write('- b\n');
  act('confirm', { confirm: [], exclude: [view().candidates[0].key] });
  const [{ key, status }] = view().held;
  assert.equal(status, 'excluded');
  act('carry', { id: view().confirmed[0].id, key });
  assert.equal(project.requirements.length, 1);
  assert.equal(view().confirmed[0].text, 'b');
});

test('どの順番で操作しても、元の要件を正しい行へ戻せる', (t) => {
  const scenes = [
    ['REQ-1 検索\nREQ-2 登録\n', 'REQ-1 検索\nREQ-2 新規\nREQ-3 登録\n', [0, 2]],
    ['REQ-1 検索\nREQ-2 登録\n', 'REQ-1 登録\nREQ-2 検索\n', [1, 0]],
    ['- 期限は14日\n- 検索\n', '- 期限は7日\n- 新規\n- 検索する\n', [0, 2]],
    ['番号\t要件\n101\t検索\n102\t登録\n', '番号\t要件\n101\t登録\n102\t検索\n', [1, 0]],
  ];
  // 手元で深く調べるときは REQUIREMENT_DEPTH を増やす。
  const depths = Number(process.env.REQUIREMENT_DEPTH ?? 3);
  let ends = 0;
  for (const [before, after, goal] of scenes) {
    const made = prepare(before);
    made.confirmAll();
    const ids = made.view().confirmed.map(({ id }) => id);
    made.write(after);
    const { project, view, act } = made;
    const keys = readUnits(after).units.map(({ key }) => key);
    const rows = () => project.requirements;
    const attempt = (action, body) => {
      const saved = structuredClone(rows());
      try {
        act(action, body);
        return JSON.stringify(rows()) !== JSON.stringify(saved);
      } catch {
        project.requirements = saved;
        return false;
      }
    };
    const shape = () =>
      JSON.stringify(
        rows().map((row) => [
          ids.indexOf(row.id),
          keys.indexOf(row.digest),
          row.digest.length,
          row.status,
          row.text === null,
        ]),
      );
    const check = () => {
      const saved = structuredClone(rows());
      const held = rows()
        .filter((row) => row.status === 'confirmed')
        .map((row) => row.digest);
      assert.equal(new Set(held).size, held.length, '1つの行を2件で持たない');
      for (const [i, id] of ids.entries()) {
        const key = keys[goal[i]];
        const row = () => rows().find((item) => item.id === id);
        const done = () => row().status === 'confirmed' && row().digest === key;
        const owner = rows().find(
          (item) => item.id !== id && item.status === 'confirmed' && item.digest === key,
        );
        if (owner) act('withdraw', { id: owner.id });
        // 画面に出る選択肢だけで直せること。
        if (!done()) {
          const offered = [...view().candidates, ...view().held].map((unit) => unit.key);
          assert.ok(offered.includes(key), shape());
          act('carry', { id, key });
        }
        assert.ok(done());
      }
      assert.ok(ids.every((id, i) => rows().find((r) => r.id === id).digest === keys[goal[i]]));
      project.requirements = saved;
      ends++;
    };
    const seen = new Set();
    let states = [structuredClone(rows())];
    for (let depth = 0; depth < depths; depth++) {
      const next = [];
      for (const state of states) {
        const moves = [];
        project.requirements = structuredClone(state);
        const { candidates, last } = view();
        for (const { key } of candidates)
          moves.push(
            ['confirm', { confirm: [key], exclude: [] }],
            ['confirm', { confirm: [], exclude: [key] }],
          );
        if (last) moves.push(['undo', { batch: last.id }]);
        for (const { id } of state) {
          for (const action of ['withdraw', 'restore', 'erase']) moves.push([action, { id }]);
          for (const key of keys) moves.push(['carry', { id, key }]);
        }
        for (const [action, body] of moves) {
          project.requirements = structuredClone(state);
          if (!attempt(action, body) || seen.has(shape())) continue;
          // 最初の確定そのものを取り消した場合は、戻す要件がない。
          if (!ids.every((id) => rows().some((row) => row.id === id))) continue;
          seen.add(shape());
          check();
          next.push(structuredClone(rows()));
        }
      }
      states = next;
    }
  }
  assert.ok(ends > 200, String(ends));
  t.diagnostic(ends + '通り');
});

test('振り直しと同時に文も直した仕様書では、番号が同じ行を初めから選ばせない', () => {
  const { write, confirmAll, view, act } = prepare('REQ-1 検索できる\nREQ-2 登録できる\n');
  confirmAll();
  const row = () => view().confirmed.find(({ number }) => number === 'REQ-2');
  write('REQ-1 検索できる\nREQ-2 ログインできる\nREQ-3 登録できること\n');
  assert.deepEqual([row().state, row().doubt], ['changed', true]);
  // 新しい番号の行を先に確定しても、疑いは消えない。
  confirmAll();
  assert.equal(row().doubt, true);
  // 番号が増えず、ほかに手がかりもなければ、同じ番号の行を初めから選ぶ。
  write('REQ-1 検索できる\nREQ-2 すぐ登録できる\nREQ-3 登録できること\n');
  assert.equal(row().doubt, false);
  act('carry', { id: row().id, key: row().now.key });
});

test('番号だけが変わった要件は、1対1で合うものだけをまとめて引き継げる', () => {
  for (const mark of [(i) => `(${i}) `, (i) => `1.${i} `, (i) => `REQ-${i} `, (i) => `1-${i} `]) {
    const text = (rows) => rows.map((x, i) => mark(i + 1) + x).join('\n');
    const names = Array.from({ length: 50 }, (_, i) => '機能' + String.fromCharCode(0x4e00 + i));
    const { write, confirmAll, view, act, project } = prepare(text(names));
    confirmAll();
    const ids = project.requirements.map(({ id }) => id);
    write(text([...names.slice(0, 25), '新しい機能', ...names.slice(25)]));
    const moves = view().confirmed.filter(({ move }) => move);
    assert.equal(moves.length, 25);
    act('carryAll', { ids: moves.map(({ id }) => id) });
    assert.equal(view().specs[0].review, 0);
    assert.deepEqual(
      view().confirmed.map(({ id, text: now }) => [id, now.replace(/^\S+ /, '')]),
      ids.map((id, i) => [id, names[i]]),
    );
    assert.equal(view().candidates.length, 1);
    assert.throws(() => act('carryAll', { ids: [ids[0]] }), /選び直して/);
  }
  const values = prepare('1.5 秒以内に返す\n1.1 同じ\n1.2 同じ\n');
  values.confirmAll();
  values.write('3.5 秒以内に返す\n2.1 同じ\n2.2 同じ\n');
  assert.ok(
    values.view().confirmed.every(({ move }) => !move),
    '値かもしれない数字と、1つに決まらない文は含めない',
  );
});

test('値の変更は「番号だけが変わった」に含めず、番号とはっきり分かる振り直しだけを含める', () => {
  const moved = (before, after) => {
    const { write, confirmAll, view } = prepare(before);
    confirmAll();
    write(after);
    return view()
      .confirmed.filter(({ move }) => move)
      .map(({ text, move }) => text + ' → ' + move.text);
  };
  const values = [
    ['12 桁以上', '8 桁以上'],
    ['3 段階で承認', '2 段階で承認'],
    ['2 名で承認', '1 名で承認'],
    ['100 ユーザーまで', '50 ユーザーまで'],
    ['5 営業日以内', '3 営業日以内'],
    ['24 時間', '12 時間'],
    ['1.5 秒以内', '3.5 秒以内'],
    ['3 世代保管', '5 世代保管'],
    ['2 要素で認証', '1 要素で認証'],
    ['10 項目', '20 項目'],
    ['99.9 %', '90.9 %'],
    ['8 GB 以上', '4 GB 以上'],
    ['1,000 件', '2,000 件'],
    ['7 日間', '3 日間'],
    ['3 階層まで', '4 階層まで'],
    ['256 ビット', '128 ビット'],
    ['10 MB まで', '20 MB まで'],
    ['4 桁', '6 桁'],
    ['5 台', '7 台'],
    ['30 歳以上', '20 歳以上'],
    // 章番号と同じ形の値と、番号の後に続く値。
    ['1.5 メートル以内', '2.5 メートル以内'],
    ['1-2 営業日', '2-3 営業日'],
    ['10.0.0.1 へ接続', '10.0.0.9 へ接続'],
    ['① 12 桁以上', '② 8 桁以上'],
    ['(1) 12 桁以上', '(2) 8 桁以上'],
  ];
  const sections = (names) => names.map((name, i) => `1.${i + 1} ${name}`).join('\n');
  for (const [a, b] of values) {
    assert.deepEqual(moved(`${a}のA\n${a}のB\n`, `${b}のA\n${b}のB\n`), [], a);
    // 本当の番号の振り直しに混ざっても、値の変更だけを除く。
    const mixed = moved(
      sections(['検索', '登録', '削除']) + `\n\n${a}とする\n`,
      sections(['新規', '検索', '登録', '削除']) + `\n\n${b}とする\n`,
    );
    assert.deepEqual(mixed, ['1.1 検索 → 1.2 検索', '1.2 登録 → 1.3 登録', '1.3 削除 → 1.4 削除']);
  }
  const table = (head, rows) =>
    [`| ${head} | 内容 |`, '|---|---|', ...rows.map((row) => `| ${row.join(' | ')} |`)].join('\n');
  const tabbed = (head, rows) => [[head, '内容'], ...rows].map((row) => row.join('\t')).join('\n');
  const old = [
    [1, '登録件数'],
    [2, '検索結果'],
  ];
  const now = [
    [1, '新規'],
    [2, '登録件数'],
    [3, '検索結果'],
  ];
  for (const form of [table, tabbed]) {
    for (const head of ['上限', '件数', '項目', '要件'])
      assert.deepEqual(moved(form(head, old), form(head, now)), [], head);
    for (const head of ['ID', '要件ID', '要件番号', '機能ID'])
      assert.equal(moved(form(head, old), form(head, now)).length, 2, head);
    // IDの表に続く別の表の値は、番号とみなさない。
    const after = (rows) => form('ID', old) + '\n' + form('上限', rows).split('\n')[0] + '\n';
    const tail = (value) => (form === table ? `| ${value} | 応答 |` : `${value}\t応答`);
    assert.deepEqual(moved(after([]) + tail(100), after([]) + tail(500)), []);
  }
  const numbers = [
    (i) => `(${i}) `,
    (i) => `（${i}）`,
    (i) => '①②③④'[i - 1],
    (i) => `#${i} `,
    (i) => `2.${i} `,
    (i) => `3.1.${i} `,
    (i) => `1-${i} `,
    (i) => `REQ-${i} `,
    (i) => `[F-01-${i}] `,
    (i) => `要件${i}：`,
  ];
  for (const mark of numbers) {
    const list = (names) => names.map((name, i) => mark(i + 1) + name).join('\n');
    // 単位と同じ字で始まる文も、番号とはっきり分かれば含める。
    const names = ['検索できる', '登録できる', '削除できる'];
    assert.equal(moved(list(names), list(['新規', ...names])).length, 3, mark(1));
  }
});

test('直前のまとめた確定と対象外だけを取り消し、後で触った要件は残す', (t) => {
  // 2つの組が同じ時刻でも、後の組を直前とする。
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2027-01-03T00:00:00Z') });
  const { write, view, act, project, confirmAll, states } = prepare('- a\n- b\n- c\n- d\n- e\n');
  const keys = Object.fromEntries(view().candidates.map(({ text, key }) => [text, key]));
  act('confirm', { confirm: [keys.a], exclude: [] });
  assert.equal(view().last.confirmed, 1);
  act('confirm', { confirm: [keys.b, keys.c, keys.d], exclude: [keys.e] });
  const { last } = view();
  assert.deepEqual([last.confirmed, last.excluded, last.kept, last.name], [3, 1, 0, '田中']);
  const id = (text) => project.requirements.find((row) => row.text === text).id;
  act('withdraw', { id: id('b') });
  act('restore', { id: id('b') });
  write('- a\n- b\n- c\n- d2\n- e\n');
  assert.deepEqual([view().last.confirmed, view().last.excluded, view().last.kept], [1, 1, 2]);
  assert.throws(() => act('undo', { batch: 'x' }), /選び直して/);
  act('undo', { batch: last.id });
  assert.deepEqual(
    states().map(([, text]) => text),
    ['a', 'b', 'd'],
  );
  assert.deepEqual(
    view().candidates.map(({ text }) => text),
    ['c', 'd2', 'e'],
  );
  confirmAll();
  assert.equal(new Set(project.requirements.map(({ number }) => number)).size, 6);
  // 候補に戻して記録がなくなった行は、残す件数に数えない。
  const next = prepare('- a\n- b\n- c\n');
  const [first, ...others] = next.view().candidates.map(({ key }) => key);
  next.act('confirm', { confirm: [first], exclude: others });
  next.act('restore', { id: next.view().excluded[0].id });
  const { confirmed, excluded, kept } = next.view().last;
  assert.deepEqual([confirmed, excluded, kept], [1, 1, 0]);
});
