import { test } from 'node:test';
import assert from 'node:assert/strict';
import { textVersion } from '../../../../app/core/version.mjs';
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

test('行を挿入して連番がずれただけなら、大量の確認を求めず、番号のずれだけを示す', () => {
  const body = Array.from({ length: 300 }, (_, i) => '要件その' + i);
  for (const first of [1, 101]) {
    const table = (rows) =>
      ['No\t内容', ...rows.map((text, i) => first + i + '\t' + text)].join('\n');
    const { write, confirmAll, view } = prepare(table(body));
    confirmAll();
    write(table(['先頭に足す', ...body.slice(0, 100), '途中に足す', ...body.slice(100)]));
    assert.equal(view().specs[0].review, 0);
    assert.equal(view().candidates.length, 2);
    const row = view().confirmed[0];
    assert.deepEqual(
      [row.state, row.marks, row.nowMarks],
      ['same', [String(first)], [String(first + 1)]],
    );
  }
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
