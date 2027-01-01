import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { setImmediate as flush } from 'node:timers/promises';

const file = (name) =>
  readFileSync(
    new URL('../../../../front/pages/implementation-chat/' + name, import.meta.url),
    'utf8',
  );
// 共通部品は import の代わりに同じ実装を埋め込む。
const inline = (_, names, name) =>
  'const ' + names + '=(()=>{' +
  readFileSync(new URL('../../../../front/shared/' + name, import.meta.url), 'utf8').replace(/^export /gm, '') +
  ';return ' + names + ';})();';
const source = file('ui.js')
  .replace(/^import .*;/, 'const request=window.request;')
  .replace(/^import (.*) from '\/static\/shared\/(.*)';/gm, inline)
  .replace("import('/shared/chat-approval.js')", 'window.approval()');
function history(id) {
  return {
    projectId: 'p',
    instructions: [{ id, taskId: id, instruction: '依頼 ' + id, ai: 'Claude' }],
    results: [
      {
        resultId: 'result-' + id,
        instructionId: id,
        analysisId: 'previous',
        status: 'success',
        text: JSON.stringify({ patch: '<img>', blocks: [{ reason: '確認' }] }),
        targetPaths: ['a'],
        changeIds: [],
      },
    ],
  };
}
function setup(t, override = () => {}, mount = () => () => {}) {
  const dom = new JSDOM(file('implementation-chat.html'), {
    url: 'http://localhost/implementation-chat#local',
    runScripts: 'outside-only',
  });
  const w = dom.window;
  t.after(() => w.close());
  const $ = (id) => w.document.getElementById(id);
  Object.assign($('app-nav').dataset, { projectState: 'ready', activeProjectId: 'p' });
  const tasks = ['a', 'b'].map((id) => ({ id, title: id, ruleIds: ['r'], ruleSource: 'task' }));
  const handlers = {
    '/api/ai-rules/instructions?tracked': { projectId: 'p', paths: ['a', 'b'] },
    '/api/projects': { activeProjectId: 'p' },
    '/api/ai-settings': { state: 'ready', claudeConfigured: true },
    '/api/ai-rules': {
      projectId: 'p',
      name: '案件',
      tasks,
      templates: [{ id: 't', title: '雛形' }],
      rules: [{ id: 'r', title: '規約' }],
      targets: { a: ['a'], b: ['b'] },
    },
    '/api/implementation': { projectId: 'p', tasks, impacts: { a: { id: 'current' } } },
  };
  const calls = [];
  w.request = async (path, options) => {
    const body = options.body && JSON.parse(options.body);
    if (body) calls.push(body);
    return override(path, body) ?? handlers[path] ?? history(path.at(-1));
  };
  w.approval = async () => ({ mountChatApproval: mount });
  w.eval("'use strict';\n" + source);
  return { $, w, calls, handlers };
}
test('タスク変更で遅延した履歴と承認部品を破棄し結果の分析IDを渡す', async (t) => {
  const pending = Promise.withResolvers();
  let late = false;
  const mounted = [];
  const { $, w } = setup(
    t,
    (path) => (late && path.endsWith('=b') ? pending.promise : undefined),
    (_, data) => {
      mounted.push(data.analysisId);
      return () => mounted.push('破棄');
    },
  );
  await flush();
  $('implement').click();
  await flush();
  assert.deepEqual(mounted, ['previous']);
  assert.equal($('history').querySelector('img'), null);
  assert.ok($('rules').querySelector('input').checked);
  late = true;
  $('task').value = 'b';
  $('task').onchange();
  await flush();
  $('task').value = 'a';
  $('task').onchange();
  await flush();
  pending.resolve(history('b'));
  await flush();
  assert.deepEqual(mounted, ['previous', '破棄', 'previous']);
  assert.doesNotMatch($('history').textContent, /依頼 b/);
  const load = Promise.withResolvers();
  w.approval = () => load.promise;
  $('reload').click();
  await flush();
  $('app-nav').dataset.projectState = 'switching';
  w.document.dispatchEvent(new w.Event('ach:project-state'));
  load.resolve({ mountChatApproval: () => mounted.push('古い部品') });
  await flush();
  assert.equal($('history').textContent, '');
  assert.equal($('approval').textContent, '');
  assert.equal(mounted.at(-1), '破棄');
});
test('設定の再取得で入力を保持し、IME・送信中の連打と送信失敗時の再送を防ぐ', async (t) => {
  const { $, w, calls, handlers } = setup(t, (_, body) => {
    if (body?.action === 'preview') return { previewId: 'v' };
    if (body?.action === 'providerPreview')
      return {
        confirmation: 'ok',
        analysisId: 'current',
        payload: { model: 'mock' },
        targetPaths: ['a'],
      };
    if (body?.action === 'send') throw new Error('hidden');
  });
  handlers['/api/ai-settings'].state = 'missing';
  await flush();
  $('implement').click();
  $('request').value = '依頼';
  $('request').dispatchEvent(new w.Event('input', { bubbles: true }));
  assert.ok($('preview').disabled);
  assert.match($('missing').textContent, /AI接続/);
  assert.match($('connect').href, /ai-settings\?view=codex&from=chat/);
  assert.equal($('connect').target, '_blank');
  assert.equal($('connect').rel, 'noopener');
  handlers['/api/ai-settings'].state = 'ready';
  $('reload').click();
  await flush();
  assert.equal($('request').value, '依頼');
  $('targets').querySelector('input').click();
  $('request').dispatchEvent(
    new w.KeyboardEvent('keydown', { ctrlKey: true, key: 'Enter', isComposing: true }),
  );
  await flush();
  assert.equal(calls.length, 0);
  $('preview').click();
  await flush();
  $('send').click();
  $('send').click();
  await flush();
  assert.deepEqual(
    calls.map((c) => c.action),
    ['preview', 'providerPreview', 'send'],
  );
  assert.ok($('confirmation').hidden);
  assert.equal($('request').value, '依頼');
  assert.match($('status').textContent, /再送せず/);
  assert.doesNotMatch($('status').textContent, /hidden/);
});

test('相談は未分析で確認でき、切替前の確認と回答を再利用しない', async (t) => {
  const late = Promise.withResolvers();
  const preview = Promise.withResolvers();
  const { $, w, handlers, calls } = setup(t, (path, body) => {
    if (path.endsWith('?consult'))
      return body.action === 'preview' ? preview.promise : late.promise;
  });
  handlers['/api/ai-rules'].targets.a = [];
  handlers['/api/ai-rules'].templates = [];
  handlers['/api/ai-rules'].rules = [];
  handlers['/api/implementation'].impacts = {};
  await flush();
  $('request').value = 'いま設定されているタスク読めている？';
  $('request').dispatchEvent(new w.Event('input', { bubbles: true }));
  $('preview').click();
  await flush();
  assert.equal($('confirmation').hidden, true);
  assert.equal(calls[0].targetPaths.length, 0);
  $('implement').click();
  preview.resolve({ confirmation: 'single', materials: '' });
  await flush();
  assert.equal(calls.length, 1);
  assert.ok($('preview').disabled);
  $('consult').click();
  $('preview').click();
  await flush();
  $('preview').click();
  await flush();
  assert.deepEqual(
    calls.map((c) => c.action),
    ['preview', 'preview', 'send'],
  );
  $('implement').click();
  $('consult').click();
  assert.ok($('preview').disabled);
  late.resolve({ status: 'answered', answer: '以前の回答' });
  await flush();
  assert.doesNotMatch($('history').textContent, /以前の回答/);
  assert.equal($('preview').disabled, false);
});
test('タスク変更後の一覧に旧応答・添付選択を混ぜない', async (t) => {
  const late = Promise.withResolvers();
  let delay = false;
  const { $, w } = setup(t, (path) =>
    delay && path.endsWith('?tracked') ? late.promise : undefined,
  );
  await flush();
  $('tracked').querySelector('input').click();
  delay = true;
  $('reload').click();
  await flush();
  delay = false;
  w.confirm = () => true;
  $('task').value = 'b';
  $('task').onchange();
  await flush();
  late.resolve({ projectId: 'p', paths: ['stale.txt'] });
  await flush();
  assert.equal($('task').value, 'b');
  assert.doesNotMatch($('tracked').textContent, /stale/);
  assert.equal($('tracked').querySelectorAll('input:checked').length, 0);
});

test('ページを読み直さずに案件が替わっても、前の案件の遅い応答を混ぜない', async (t) => {
  const late = Promise.withResolvers();
  let delay = false;
  const { $, w, handlers } = setup(t, (path) =>
    delay && path.endsWith('?tracked') ? late.promise : undefined,
  );
  const before = structuredClone(taskChoices(handlers));
  await flush();
  assert.match($('sources').textContent, /TASK-a/);
  delay = true;
  $('reload').click();
  await flush();
  delay = false;
  const tasks = [{ id: 'TASK-q', title: '別案件の作業', ruleIds: [], ruleSource: 'none' }];
  Object.assign(handlers['/api/ai-rules'], { projectId: 'q', tasks, targets: {} });
  Object.assign(handlers['/api/implementation'], { projectId: 'q', tasks, impacts: {} });
  Object.assign(handlers['/api/ai-rules/instructions?tracked'], {
    projectId: 'q',
    paths: ['q.txt'],
    choices: [{ id: 'TASK-q', title: '別案件の作業', kind: 'タスク' }],
  });
  handlers['/api/ai-rules/instructions?taskId=TASK-q'] = {
    projectId: 'q',
    instructions: [],
    results: [],
  };
  $('app-nav').dataset.activeProjectId = 'q';
  w.document.dispatchEvent(new w.Event('ach:project-state'));
  await flush();
  const shown = () =>
    [$('task'), $('sources'), $('tracked'), $('extras').querySelector('summary')]
      .map((item) => item.textContent)
      .join();
  assert.equal($('workspace').hidden, false, $('status').textContent);
  assert.match(shown(), /別案件の作業/);
  const settled = shown();
  late.resolve(before);
  await flush();
  assert.equal($('task').value, 'TASK-q');
  assert.equal(shown(), settled);
  assert.doesNotMatch(shown(), /TASK-a|TASK-b/);
  assert.equal($('workspace').hidden, false);
});

test('応答後に案件が往復していれば本文を捨て、受信した事実だけを表示する', async (t) => {
  const { $, w, handlers, calls } = setup(t, (_, body) => {
    if (body?.action === 'preview')
      return { materials: '', confirmation: 'once', traceId: 'local-id' };
    if (body?.action === 'send') {
      handlers['/api/implementation'].selectionRevision = 3;
      return { status: 'answered', delivery: 'received', answer: '古い案件の回答' };
    }
  });
  handlers['/api/implementation'].selectionRevision = 1;
  await flush();
  $('request').value = 'テスト';
  $('request').dispatchEvent(new w.Event('input', { bubbles: true }));
  $('preview').click();
  await flush();
  assert.ok($('workspace').hidden);
  assert.match($('status').textContent, /回答受信済み.*local-id/);
  assert.doesNotMatch(w.document.body.textContent, /古い案件の回答/);
  assert.deepEqual(
    calls.map((c) => c.action),
    ['preview', 'send'],
  );
});

function taskChoices(handlers) {
  const tasks = handlers['/api/ai-rules'].tasks;
  for (const task of tasks) task.id = 'TASK-' + task.id;
  const listing = handlers['/api/ai-rules/instructions?tracked'];
  listing.choices = tasks.map(({ id, title }) => ({ id, title, kind: 'タスク' }));
  return listing;
}

test('初回の添付検査が遅れても切替先と手動解除を上書きしない', async (t) => {
  const late = Promise.withResolvers();
  const { $, handlers, calls } = setup(t, (_, body) => {
    if (body?.action === 'inspect')
      return body.taskId === 'TASK-a' ? late.promise : { materials: 'タスク　b\n次の説明' };
  });
  taskChoices(handlers);
  await flush();
  assert.deepEqual(calls[0].sourceIds, ['TASK-a']);
  assert.ok($('preview').disabled);
  $('task').value = 'TASK-b';
  $('task').onchange();
  await flush();
  assert.deepEqual(calls[1].sourceIds, ['TASK-b']);
  assert.match($('extras').querySelector('summary').textContent, /次の説明/);
  $('sources').querySelector('input:checked').click();
  $('reload').click();
  await flush();
  late.resolve({ materials: '旧本文' });
  await flush();
  assert.equal(calls.length, 2);
  assert.equal($('sources').querySelector('input:checked'), null);
  assert.match($('extras').querySelector('summary').textContent, /質問のみ/);
  assert.doesNotMatch($('materials').textContent, /旧本文|次の説明/);
});

test('Tool オフ・一覧の世代違い・別種別・不正リンクでは自動添付しない', async (t) => {
  for (const state of ['disabled', 'stale', 'wrongKind', 'invalid', 'missing']) {
    const { $, handlers, w, calls } = setup(t);
    const listing = taskChoices(handlers);
    if (state === 'disabled') handlers['/api/ai-rules'].disabledTools = ['get_task'];
    if (state === 'stale') listing.selectionRevision = 999;
    if (state === 'wrongKind') listing.choices[0].kind = '規約';
    if (state === 'invalid') w.history.replaceState(null, '', '?taskId=TASK-none');
    if (state === 'missing') handlers['/api/implementation'].tasks = [];
    await flush();
    assert.equal($('sources').querySelector('input:checked'), null, state);
    assert.equal(calls.length, 0, state);
    if (state === 'invalid' || state === 'missing') assert.ok($('workspace').hidden);
  }
});

test('案件の再同期中は送信を止め、同じ世代だけ下書きと解除状態を復元する', async (t) => {
  const { $, handlers, w, calls } = setup(t, (_, body) => {
    if (body?.action === 'inspect') return { materials: 'タスク　a' };
  });
  const listing = taskChoices(handlers);
  const impl = handlers['/api/implementation'];
  listing.selectionRevision = impl.selectionRevision = 1;
  const publish = (projectState, activeProjectId) => {
    Object.assign($('app-nav').dataset, { projectState, activeProjectId });
    w.document.dispatchEvent(new w.Event('ach:project-state'));
  };
  await flush();
  $('request').value = '保持する質問';
  $('sources').querySelector('input:checked').click();
  assert.ok(!$('preview').disabled);
  publish('loading', '');
  assert.ok($('preview').disabled);
  $('preview').click();
  publish('ready', 'p');
  await flush();
  assert.equal($('request').value, '保持する質問');
  assert.equal($('sources').querySelector('input:checked'), null);
  assert.deepEqual(
    calls.map((body) => body.action),
    ['inspect'],
  );
  publish('loading', '');
  listing.selectionRevision = impl.selectionRevision = 2;
  publish('ready', 'p');
  await flush();
  assert.equal($('request').value, '');
  assert.equal(calls.at(-1).selectionRevision, 2);
  $('request').value = '旧案件';
  publish('loading', '');
  publish('ready', 'other');
  assert.equal($('request').value, '');
  assert.equal($('sources').childElementCount, 0);
  assert.ok($('workspace').hidden);
});

test('任意の対応表・テスト候補は実装依頼を妨げず、必須のオフは停止する', async (t) => {
  const trace = 'check_traceability', local = 'generate_test_cases', uml = 'generate_uml';
  const gate = 'check_phase_gate';
  for (const disabled of [[], [trace], [local], [gate], [uml], [trace, local], [trace, local, gate, uml], [trace, local, gate, 'get_task']]) {
    const { $, w, handlers, calls } = setup(t);
    handlers['/api/ai-rules'].disabledTools = disabled;
    await flush();
    $('implement').click();
    $('request').value = '依頼';
    $('request').dispatchEvent(new w.Event('input', { bubbles: true }));
    $('targets').querySelector('input').click();
    await flush();
    assert.equal($('preview').disabled, disabled.includes('get_task'));
    assert.doesNotMatch($('missing').textContent, /check_traceability|generate_test_cases|generate_uml|check_phase_gate/);
    assert.equal(calls.length, 0);
  }
});

test('相談の拒否・制限は原因と次の操作を示し、質問と選択した資料を残す', async (t) => {
  let result;
  const { $, w, handlers } = setup(t, (_, body) => {
    if (body?.action === 'inspect') return { materials: 'タスク　a\n説明' };
    if (body?.action === 'preview')
      return { materials: 'タスク　a\n説明', confirmation: 'once', traceId: 'local-id' };
    if (body?.action === 'send') {
      if (result instanceof Error) throw result;
      return result;
    }
  });
  taskChoices(handlers);
  await flush();
  $('request').value = '認証の脆弱性を直したい';
  $('request').dispatchEvent(new w.Event('input', { bubbles: true }));
  $('tracked').querySelector('input[value=a]').click();
  await flush();
  const rejected = Object.assign(new Error('未送信。値を伏せ字にしてください。'), {
    consultation: { stage: 'beforeSend', reason: 'secret' },
  });
  for (const [value, expected] of [
    [{ status: 'invalid', failure: 'refused', delivery: 'sent' }, /提供元.*見送り.*故障ではありません/],
    [{ status: 'invalid', failure: 'hidden', delivery: 'received' }, /このアプリが本文を非表示.*拒否ではありません/],
    [{ status: 'failed', failure: 'rate', delivery: 'sent' }, /利用量の上限.*残しています/],
    [{ status: 'unknown', failure: 'timeout', delivery: 'unknown' }, /時間内に.*再送せず/],
    [rejected, /値を伏せ字/],
    [new Error('internal'), /再送せず/],
  ]) {
    result = value;
    $('preview').click();
    await flush();
    await flush();
    assert.match($('status').textContent, expected);
    assert.doesNotMatch($('status').textContent, /internal/);
    assert.equal($('request').value, '認証の脆弱性を直したい');
    assert.ok($('sources').querySelector('input').checked);
    assert.ok($('tracked').querySelector('input[value=a]').checked);
    assert.equal($('preview').disabled, false);
  }
  result = { status: 'answered', answer: '回答', delivery: 'received' };
  $('preview').click();
  await flush();
  await flush();
  assert.equal($('extras').querySelectorAll('input:checked').length, 0);
});

test('実装依頼の履歴は拒否・利用制限・時間切れの理由と次の操作を区別する', async (t) => {
  const states = [
    ['invalid', 'refused'],
    ['failed', 'rate'],
    ['failed', 'auth'],
    ['unknown', 'timeout'],
    ['failed', 'internal'],
  ];
  const { $ } = setup(t, (path) => {
    if (!path.endsWith('=a')) return;
    const data = history('a');
    const { instructions, results } = data;
    data.instructions = states.map((_, i) => ({ ...instructions[0], id: 'i' + i }));
    data.results = states.map(([status, failure], i) => ({
      ...results[0],
      resultId: 'r' + i,
      instructionId: 'i' + i,
      status,
      failure,
    }));
    return data;
  });
  await flush();
  $('implement').click();
  await flush();
  const text = $('history').textContent;
  for (const expected of [/見送りました/, /利用量の上限/, /API キーが無効/, /時間内に回答/])
    assert.match(text, expected);
  assert.doesNotMatch(text, /internal/);
});

test('判断できない記述がある相談だけ、箇所を示して確認するまで送信しない', async (t) => {
  let cautions = [{ place: '質問', line: 1, name: 'password' }];
  const { $, w, calls } = setup(t, (_, body) => {
    if (body?.action === 'preview')
      return { materials: '', confirmation: 'once', traceId: 'local-id', ...(cautions ? { cautions, moreCautions: 7 } : {}) };
    if (body?.action === 'send') return { status: 'answered', answer: '回答', delivery: 'received' };
  });
  const sent = () => calls.filter((body) => body.action === 'send');
  const type = (value) => {
    $('request').value = value;
    $('request').dispatchEvent(new w.Event('input', { bubbles: true }));
  };
  await flush();
  type('password foobarbaz');
  $('preview').click();
  await flush();
  assert.equal(sent().length, 0);
  assert.equal($('doubts').hidden, false);
  assert.match($('doubts').textContent, /質問\s1行目\s「password」の近く ●●●●/);
  assert.match($('doubts').textContent, /ほかに7件あります/);
  assert.doesNotMatch($('doubts').textContent, /foobarbaz/);
  assert.match($('status').textContent, /まだ送信していません/);

  // 入力を変えたら確認をやり直す。
  type('password foobarbaz を直す');
  assert.ok($('doubts').hidden);
  $('preview').click();
  await flush();
  // 確認した後に別の箇所が増えた場合も送らない。
  cautions = [...cautions, { place: '質問', line: 2, name: 'token' }];
  $('doubts').querySelector('button').click();
  await flush();
  await flush();
  assert.equal(sent().length, 0);
  assert.match($('doubts').textContent, /2行目\s「token」/);
  $('doubts').querySelector('button').click();
  await flush();
  await flush();
  assert.equal(sent().length, 1);
  assert.equal(sent()[0].acknowledged, true);

  cautions = undefined;
  type('パスワード検証を直す');
  $('preview').click();
  await flush();
  await flush();
  assert.equal(sent().length, 2);
  assert.ok(!('acknowledged' in sent()[1]));
  assert.ok($('doubts').hidden);
});

test('実装依頼は判断できない記述を確認するまで送信ボタンを使えない', async (t) => {
  const { $, w, calls } = setup(t, (_, body) => {
    if (body?.action === 'preview') return { previewId: 'v' };
    if (body?.action === 'providerPreview')
      return {
        confirmation: 'ok',
        analysisId: 'current',
        payload: { model: 'mock' },
        targetPaths: ['a'],
        cautions: [{ place: 'ファイル a', line: 3, name: 'token' }],
      };
    if (body?.action === 'send') return { status: 'failed', failure: 'rate', resultId: 'r' };
  });
  await flush();
  $('implement').click();
  $('request').value = '依頼';
  $('request').dispatchEvent(new w.Event('input', { bubbles: true }));
  $('targets').querySelector('input').click();
  $('preview').click();
  await flush();
  await flush();
  assert.match($('doubts').textContent, /ファイル a\s3行目/);
  assert.ok($('send').disabled);
  $('doubts').querySelector('input').click();
  assert.equal($('send').disabled, false);
  $('doubts').querySelector('input').click();
  assert.ok($('send').disabled);
  $('doubts').querySelector('input').click();
  $('send').click();
  await flush();
  const sent = calls.filter((body) => body.action === 'send');
  assert.equal(sent.length, 1);
  assert.equal(sent[0].acknowledged, true);
});

test('実装依頼は資料と新規許可を送り、未選択だけを全ファイルとして扱う', async (t) => {
  const { $, w, handlers, calls } = setup(t, (path, body) => {
    if (body?.action === 'inspect') return { materials: '本文' };
    if (path === '/api/implementation/impact') return { id: 'whole', scope: 'all' };
    if (body?.action === 'preview') return { previewId: 'v' };
    if (body?.action === 'providerPreview')
      return {
        confirmation: 'ok',
        analysisId: 'whole',
        payload: { model: 'mock' },
        targetPaths: ['a', 'b'],
        coverage: { total: 2, included: 1, omitted: ['b'], excluded: 3, excludedPaths: ['c'] },
      };
  });
  handlers['/api/ai-rules'].targets.a = [];
  handlers['/api/implementation'].impacts = {};
  handlers['/api/ai-rules/instructions?tracked'].choices = [
    { id: 'SPEC-a', kind: '仕様書', title: '仕様' },
    { id: 'CHECKLIST-a', kind: '観点表', title: '観点（実装）' },
    { id: 'suggest_next_task:a', kind: '次の作業', title: '次' },
    { id: 'check_phase_gate:p', kind: '工程', title: '工程' },
  ];
  await flush();
  assert.equal($('sources').querySelectorAll('input').length, 4);
  $('sources').querySelector('[value="SPEC-a"]').click();
  await flush();
  $('implement').click();
  // 相談の添付は引き継がず、実装操作で内容が変わる集計は選択肢から外す。
  assert.deepEqual(
    [...$('sources').querySelectorAll('input')].map((box) => [box.value, box.checked]),
    [
      ['SPEC-a', false],
      ['CHECKLIST-a', false],
    ],
  );
  assert.equal($('extras').hidden, false);
  assert.match($('target-scope').textContent, /すべてのファイルが対象/);
  assert.ok($('targets').hidden);
  assert.equal($('allow-new').checked, false);
  assert.ok($('allow-new').parentElement.matches('label:has(> input[type="checkbox"])'));
  $('request').value = '依頼';
  $('request').dispatchEvent(new w.Event('input', { bubbles: true }));
  $('sources').querySelector('[value="CHECKLIST-a"]').click();
  $('tracked').querySelector('[value="b"]').click();
  $('allow-new').click();
  await flush();
  assert.equal($('missing').textContent, '');
  $('preview').click();
  await flush();
  await flush();
  const [impact, preview, confirmation] = calls.filter((c) => c.action !== 'inspect');
  assert.deepEqual(impact, { projectId: 'p', taskId: 'a', scope: 'all' });
  assert.equal(preview.targetScope, 'all');
  assert.deepEqual([preview.targetPaths, preview.policy.allowedPaths], [[], []]);
  assert.deepEqual([preview.sourceIds, preview.attachedPaths], [['CHECKLIST-a'], ['b']]);
  assert.equal(confirmation.allowNewFiles, true);
  assert.match($('coverage').textContent, /追加\s許可.*対象 2 件.*省略 1 件.*除外 3 件/);
  assert.match($('coverage').querySelector('pre').textContent, /^b$/);
  assert.match($('coverage').textContent, /c\n名前を表示しないファイル 2 件/);
  $('allow-new').click();
  assert.ok($('confirmation').hidden);
  assert.equal($('coverage').textContent, '');
});

test('範囲の選択・一覧の取得失敗・対象の消失では全ファイルに広げない', async (t) => {
  for (const state of ['selected', 'failed', 'lost']) {
    const { $, handlers } = setup(t);
    const listing = handlers['/api/ai-rules/instructions?tracked'];
    if (state === 'failed') listing.projectId = 'other';
    if (state === 'lost') listing.paths = ['b'];
    await flush();
    $('implement').click();
    $('request').value = '依頼';
    $('rules').querySelector('input').checked = true;
    assert.doesNotMatch($('target-scope').textContent, /すべてのファイル/, state);
    assert.ok($('preview').disabled, state);
    if (state !== 'selected') continue;
    assert.equal($('all-files').hidden, false);
    $('all-files').click();
    assert.match($('target-scope').textContent, /すべてのファイルが対象/);
    assert.ok($('all-files').hidden);
  }
});

test('両モードで復帰時の再確認中も画面・入力・選択を残し、変更がなければ履歴を作り直さない', async (t) => {
  for (const mode of ['consult', 'implement']) {
    const { $, w, handlers } = setup(t);
    const publish = (projectState, activeProjectId = '') => {
      Object.assign($('app-nav').dataset, { projectState, activeProjectId });
      w.document.dispatchEvent(new w.Event('ach:project-state'));
    };
    await flush();
    $(mode).click();
    await flush();
    const request = $('request');
    request.value = '入力中の文章';
    request.dispatchEvent(new w.Event('input', { bubbles: true }));
    if (mode === 'implement') $('targets').querySelector('input').click();
    request.focus();
    request.setSelectionRange(2, 4);
    const entry = $('history').firstElementChild;
    const unchanged = (state) => {
      assert.ok(!$('workspace').hidden, mode + state);
      assert.equal(w.document.activeElement, request, mode + state);
      assert.deepEqual([request.selectionStart, request.selectionEnd], [2, 4]);
      assert.equal(request.value, '入力中の文章');
      assert.equal($('history').firstElementChild, entry, mode + state);
    };
    assert.ok(!$('preview').disabled);
    // focus と visibilitychange が続いても、最後の確認が終わるまで送信できない。
    for (const state of ['loading', 'loading', 'ready']) {
      publish(state, state === 'ready' ? 'p' : '');
      unchanged(state);
      assert.ok($('preview').disabled);
    }
    await flush();
    unchanged('確認後');
    assert.ok(!$('preview').disabled);
    if (mode === 'implement') assert.ok($('targets').querySelector('input').checked);

    // 取得失敗でも下書きを残して送信を止め、復旧後に再開する。
    publish('loading');
    publish('error');
    unchanged('error');
    assert.ok($('preview').disabled);
    assert.match($('status').textContent, /入力は保持/);
    let resync = 0;
    w.document.addEventListener('ach:project-resync', () => resync++);
    $('reload').click();
    assert.equal(resync, 1);
    publish('loading');
    publish('ready', 'p');
    await flush();
    assert.equal(request.value, '入力中の文章');
    assert.ok(!$('preview').disabled);

    // 規約が変わった場合は、入力を残して表示だけを更新する。
    handlers['/api/ai-rules'].rules[0].title = '改訂した規約';
    publish('loading');
    publish('ready', 'p');
    await flush();
    assert.match($('rules').textContent, /改訂した規約/);
    assert.equal(w.document.activeElement, request);
    assert.equal(request.value, '入力中の文章');
  }
});

test('回答待ちに画面へ復帰しても会話を失わず、案件の確認後に回答を表示する', async (t) => {
  const answer = Promise.withResolvers();
  const { $, w, calls } = setup(t, (_, body) => {
    if (body?.action === 'preview') return { materials: '', confirmation: 'once', traceId: 'x' };
    if (body?.action === 'send') return answer.promise;
  });
  const publish = (projectState, activeProjectId = '') => {
    Object.assign($('app-nav').dataset, { projectState, activeProjectId });
    w.document.dispatchEvent(new w.Event('ach:project-state'));
  };
  await flush();
  $('request').value = '質問';
  $('request').dispatchEvent(new w.Event('input', { bubbles: true }));
  $('preview').click();
  await flush();
  publish('loading');
  answer.resolve({ status: 'answered', delivery: 'received', answer: '待っていた回答' });
  await flush();
  assert.doesNotMatch($('history').textContent, /待っていた回答/);
  publish('ready', 'p');
  await flush();
  assert.match($('history').textContent, /待っていた回答/);
  assert.deepEqual(
    calls.map((c) => c.action),
    ['preview', 'send'],
  );
});

test('実装依頼の結果が再確認中に届いても画面を閉じず、確認後に結果を案内する', async (t) => {
  const result = Promise.withResolvers();
  const { $, w } = setup(t, (_, body) => {
    if (body?.action === 'preview') return { previewId: 'v' };
    if (body?.action === 'providerPreview')
      return {
        confirmation: 'ok',
        analysisId: 'current',
        payload: { model: 'mock' },
        targetPaths: ['a'],
      };
    if (body?.action === 'send') return result.promise;
  });
  const publish = (projectState, activeProjectId = '') => {
    Object.assign($('app-nav').dataset, { projectState, activeProjectId });
    w.document.dispatchEvent(new w.Event('ach:project-state'));
  };
  await flush();
  $('implement').click();
  $('request').value = '依頼';
  $('request').dispatchEvent(new w.Event('input', { bubbles: true }));
  $('targets').querySelector('input').click();
  $('preview').click();
  await flush();
  assert.ok(!$('confirmation').hidden);
  // 内容が同じなら、再確認の間だけ送信を止め、確認の表示は残す。
  publish('loading');
  assert.ok(!$('confirmation').hidden);
  assert.ok($('send').disabled);
  publish('ready', 'p');
  await flush();
  assert.ok(!$('send').disabled);
  $('send').click();
  await flush();
  publish('loading');
  result.resolve({ status: 'success', resultId: 'result-a' });
  await flush();
  assert.ok(!$('workspace').hidden);
  publish('ready', 'p');
  await flush();
  assert.match($('status').textContent, /成功 · result-a/);
  assert.equal($('request').value, '');
});

const publisher = ({ $, w }) => (projectState, activeProjectId = '') => {
  Object.assign($('app-nav').dataset, { projectState, activeProjectId });
  w.document.dispatchEvent(new w.Event('ach:project-state'));
};
const write = ({ $, w }, value) => {
  $('request').value = value;
  $('request').dispatchEvent(new w.Event('input', { bubbles: true }));
};
const settle = async () => {
  for (let i = 0; i < 6; i++) await flush();
};

test('照合の通信中に復帰しても、完了順によらず入力・選択・回答を維持する', async (t) => {
  for (const scene of ['資料選択後', '送信前', '回答受信後', '実装依頼の確認準備'])
    for (const order of ['照合が先', '案件が先', '案件が変化']) {
      const name = scene + '・' + order;
      let gate;
      let armed = false;
      const ui = setup(t, (path, body) => {
        if (body?.action === 'inspect') {
          armed ||= scene === '資料選択後';
          return { materials: '仕様本文' };
        }
        if (body?.action === 'preview')
          return { previewId: 'v', materials: '', confirmation: 'once', traceId: 'x' };
        if (body?.action === 'providerPreview') {
          armed = true;
          return {
            confirmation: 'ok',
            analysisId: 'current',
            payload: { model: 'mock' },
            targetPaths: ['a'],
          };
        }
        if (body?.action === 'send') {
          armed ||= scene === '回答受信後';
          return { status: 'answered', delivery: 'received', answer: '届いた回答' };
        }
        if (armed && path === '/api/implementation' && !gate) {
          gate = Promise.withResolvers();
          return gate.promise;
        }
      });
      const { $, handlers, calls } = ui;
      handlers['/api/ai-rules/instructions?tracked'].choices = [
        { id: 'SPEC-1', kind: '仕様書', title: '仕様' },
      ];
      const publish = publisher(ui);
      await settle();
      const implementing = scene === '実装依頼の確認準備';
      if (implementing) $('implement').click();
      write(ui, '入力した本文');
      if (scene === '資料選択後') $('sources').querySelector('input').click();
      else {
        if (implementing) $('targets').querySelector('input').click();
        if (scene === '送信前') armed = true;
        $('preview').click();
      }
      await settle();
      assert.ok(gate, name);
      const verified = structuredClone(handlers['/api/implementation']);
      publish('loading');
      if (order !== '案件が先') {
        gate.resolve(verified);
        await settle();
        assert.ok(!$('workspace').hidden, name);
        assert.equal($('request').value, '入力した本文', name);
      }
      if (order === '案件が変化') {
        handlers['/api/implementation'].selectionRevision = 9;
        publish('ready', 'p');
        await settle();
        assert.equal($('request').value, '', name);
        assert.doesNotMatch($('history').textContent, /届いた回答/, name);
        assert.ok($('confirmation').hidden, name);
        assert.equal($('sources').querySelector('input:checked'), null, name);
        assert.equal(
          calls.filter((c) => c.action === 'send').length,
          scene === '回答受信後' ? 1 : 0,
          name,
        );
        continue;
      }
      publish('ready', 'p');
      await settle();
      if (order === '案件が先') {
        gate.resolve(verified);
        await settle();
      }
      assert.ok(!$('workspace').hidden, name);
      assert.equal($('request').value, '入力した本文', name);
      const sends = calls.filter((c) => c.action === 'send').length;
      if (scene === '資料選択後') {
        assert.ok($('sources').querySelector('input').checked, name);
        assert.equal($('materials').textContent, '仕様本文', name);
        assert.ok(!$('preview').disabled, name);
      } else if (implementing) {
        assert.ok($('targets').querySelector('input').checked, name);
        assert.ok(!$('confirmation').hidden, name);
        assert.equal(sends, 0, name);
      } else {
        assert.match($('history').textContent, /届いた回答/, name);
        assert.equal(sends, 1, name);
      }
    }
});

test('再確認中に変更したタスクを元に戻さない', async (t) => {
  for (const mode of ['consult', 'implement'])
    for (const state of ['loading', 'error']) {
      const ui = setup(t);
      const { $, w } = ui;
      const publish = publisher(ui);
      await settle();
      $(mode).click();
      w.history.replaceState(null, '', '/implementation-chat?taskId=a&projectId=p#local');
      publish('loading');
      if (state === 'error') publish('error');
      $('task').value = 'b';
      $('task').onchange();
      await settle();
      if (state === 'error') publish('loading');
      publish('ready', 'p');
      await settle();
      assert.equal($('task').value, 'b', mode + state);
      assert.match(w.location.search, /taskId=b/);
      assert.match($('history').textContent, /依頼 b/);
      assert.ok(!$('workspace').hidden);
    }
});

test('再確認の失敗中に届いた回答を、更新後に表示する', async (t) => {
  const answer = Promise.withResolvers();
  let fail = false;
  const ui = setup(t, (path, body) => {
    if (body?.action === 'preview') return { materials: '', confirmation: 'once', traceId: 'x' };
    if (body?.action === 'send') return answer.promise;
    if (fail && path === '/api/ai-settings') return Promise.reject(new Error('通信失敗'));
  });
  const { $, calls } = ui;
  const publish = publisher(ui);
  await settle();
  write(ui, '質問');
  $('preview').click();
  await settle();
  fail = true;
  publish('loading');
  publish('ready', 'p');
  await settle();
  answer.resolve({ status: 'answered', delivery: 'received', answer: '待っていた回答' });
  await settle();
  assert.doesNotMatch($('history').textContent, /待っていた回答/);
  // 失敗が続く間に押しても捨てない。
  $('reload').click();
  await settle();
  assert.match($('status').textContent, /入力は保持/);
  fail = false;
  $('reload').click();
  await settle();
  assert.match($('history').textContent, /待っていた回答/);
  assert.equal($('request').value, '質問');
  assert.equal(calls.filter((c) => c.action === 'send').length, 1);
});

test('復帰時に資料本文だけの変更を表示し、変更なしでは表示に触れず、取得失敗では送信を止める', async (t) => {
  let respond = () => ({ materials: '初版の本文' });
  const ui = setup(t, (_, body) => {
    if (body?.action === 'inspect') return respond();
  });
  const { $, handlers } = ui;
  handlers['/api/ai-rules/instructions?tracked'].choices = [
    { id: 'SPEC-1', kind: '仕様書', title: '仕様' },
  ];
  const publish = publisher(ui);
  const resume = async () => {
    publish('loading');
    publish('ready', 'p');
    await settle();
  };
  await settle();
  write(ui, '質問');
  $('sources').querySelector('input').click();
  await settle();
  const shown = $('materials').firstChild;
  await resume();
  assert.equal($('materials').firstChild, shown);
  assert.ok(!$('preview').disabled);
  respond = () => ({ materials: '改訂した本文' });
  await resume();
  assert.equal($('materials').textContent, '改訂した本文');
  assert.ok($('sources').querySelector('input').checked);
  assert.ok(!$('preview').disabled);
  // 通信の失敗は更新で復旧し、サーバーが拒否した資料は送信を止める。
  respond = () => Promise.reject(new Error('通信失敗'));
  await resume();
  assert.ok($('preview').disabled);
  respond = () => ({ materials: '改訂した本文' });
  $('reload').click();
  await settle();
  assert.ok(!$('preview').disabled);
  respond = () => Promise.reject(Object.assign(new Error('拒否'), { status: 409 }));
  await resume();
  assert.match($('materials').textContent, /本文を取得できません/);
  assert.ok($('preview').disabled);
  assert.equal($('request').value, '質問');
});

test('送信や確認の準備中に内容が変わったら送らず、入力と選択を残してやり直せる', async (t) => {
  const listingPath = '/api/ai-rules/instructions?tracked';
  for (const scene of ['consult', 'implement', 'implement・資料添付'])
    for (const at of ['準備前の照合', '内容の作成', 'サーバーの拒否'])
      for (const kind of ['本文', '題名と本文', '規約', '接続', '変更なし']) {
        const [mode, attached = mode === 'consult'] = scene.split('・');
        const name = [scene, at, kind].join('・');
        // 相談の拒否は理由の区分を返すため、別のテストで確かめる。
        if (at === 'サーバーの拒否' && (mode === 'consult' || kind === '変更なし')) continue;
        if (at === 'サーバーの拒否' && !attached && kind === '本文') continue;
        let text = '初版';
        let gate;
        let armed = false;
        const wait = (value) => {
          gate = Promise.withResolvers();
          return gate.promise.then(value);
        };
        const ui = setup(t, (path, body) => {
          const making =
            body?.action === (mode === 'consult' ? 'preview' : 'providerPreview');
          const review = () => ({
            previewId: 'v',
            materials: mode === 'consult' ? text : '',
            confirmation: '確認 ' + text,
            traceId: 'x',
            analysisId: 'current',
            payload: { model: 'mock', text },
            targetPaths: ['a'],
          });
          if (body?.action === 'inspect') return { materials: text };
          if (making && armed && at === '内容の作成' && !gate) return wait(review);
          if (making && armed && at === 'サーバーの拒否' && !gate)
            return wait(() =>
              Promise.reject(Object.assign(new Error('再照合してください。'), { status: 409 })),
            );
          if (body && body.action !== 'send') return review();
          if (body) return { status: 'answered', delivery: 'received', answer: '回答' };
          if (armed && at === '準備前の照合' && path === '/api/implementation' && !gate)
            return wait(() => ui.handlers[path]);
        });
        const { $, handlers, calls } = ui;
        const choices = [{ id: 'SPEC-1', kind: '仕様書', title: '仕様' }];
        handlers[listingPath].choices = choices;
        const publish = publisher(ui);
        await settle();
        $(mode).click();
        write(ui, '入力');
        const selected = () =>
          $(mode === 'consult' ? 'sources' : 'targets').querySelector('input');
        selected().click();
        const spec = () => $('sources').querySelector('input');
        if (mode === 'implement') {
          $('allow-new').click();
          if (attached) spec().click();
        }
        await settle();
        armed = true;
        $('preview').click();
        await settle();
        assert.ok(gate, name);
        if (kind.includes('本文')) text = '改訂';
        if (kind === '題名と本文')
          handlers[listingPath] = {
            ...handlers[listingPath],
            choices: [{ ...choices[0], title: '改題' }],
          };
        if (kind === '規約')
          handlers['/api/ai-rules'] = {
            ...handlers['/api/ai-rules'],
            rules: [{ id: 'r', title: '改訂した規約' }],
          };
        if (kind === '接続')
          handlers['/api/ai-settings'] = {
            ...handlers['/api/ai-settings'],
            claudeVersion: '別の接続',
          };
        publish('loading');
        publish('ready', 'p');
        await settle();
        gate.resolve();
        await settle();
        const sends = () => calls.filter((c) => c.action === 'send');
        // 資料を添付していなければ、資料の本文は送信内容に関係しない。
        const proceeds = kind === '変更なし' || (!attached && kind === '本文');
        assert.equal(sends().length, proceeds && mode === 'consult' ? 1 : 0, name);
        assert.equal(!$('confirmation').hidden, proceeds && mode === 'implement', name);
        assert.equal($('request').value, '入力', name);
        if (proceeds) {
          if (mode === 'implement')
            assert.match($('payload').textContent, new RegExp(text), name);
          continue;
        }
        assert.match($('status').textContent, /未送信です。.*もう一度押してください/, name);
        assert.ok(selected().checked, name);
        if (attached) assert.ok(spec().checked, name);
        assert.equal($('allow-new').checked, mode === 'implement', name);
        // 表示が最新になった後は、同じボタンでやり直せる。
        assert.ok(!$('preview').disabled, name);
        if (attached) assert.equal($('materials').textContent, text, name);
        $('preview').click();
        await settle();
        if (mode === 'consult') assert.equal(sends().at(-1)?.confirmation, '確認 ' + text, name);
        else assert.ok(!$('confirmation').hidden, name);
      }
});

test('復帰を伴わない本文の変更とサーバーの未送信の拒否でも、選択を残して最新を表示する', async (t) => {
  for (const refused of [false, true]) {
    let text = '初版';
    const ui = setup(t, (_, body) => {
      if (body?.action === 'inspect') return { materials: text };
      if (body?.action === 'preview') {
        const materials = text;
        if (refused) text = '改訂';
        return { materials, confirmation: 'once', traceId: 'x' };
      }
      if (body?.action === 'send')
        return Promise.reject(
          Object.assign(new Error('今回は未送信です。'), {
            status: 409,
            consultation: { reason: 'mismatch', stage: 'confirm', delivery: 'none' },
          }),
        );
    });
    const { $, handlers, calls } = ui;
    handlers['/api/ai-rules/instructions?tracked'].choices = [
      { id: 'SPEC-1', kind: '仕様書', title: '仕様' },
    ];
    await settle();
    write(ui, '質問');
    $('sources').querySelector('input').click();
    $('tracked').querySelector('input').click();
    await settle();
    if (!refused) text = '改訂';
    $('preview').click();
    await settle();
    assert.equal(calls.filter((c) => c.action === 'send').length, refused ? 1 : 0);
    assert.match($('status').textContent, /未送信です/);
    assert.equal($('request').value, '質問');
    assert.ok($('sources').querySelector('input').checked);
    assert.ok($('tracked').querySelector('input').checked);
    assert.equal($('materials').textContent, '改訂');
    assert.ok(!$('preview').disabled);
  }
});

test('追跡一覧だけが取得できない間は選択を外さず送信を止める', async (t) => {
  let fail = false;
  const ui = setup(t, (path, body) => {
    if (body?.action === 'inspect') return { materials: '本文' };
    if (fail && path.endsWith('?tracked')) return Promise.reject(new Error('通信失敗'));
  });
  const { $, handlers } = ui;
  handlers['/api/ai-rules/instructions?tracked'].choices = [
    { id: 'SPEC-1', kind: '仕様書', title: '仕様' },
  ];
  const publish = publisher(ui);
  await settle();
  write(ui, '質問');
  $('sources').querySelector('input').click();
  await settle();
  fail = true;
  publish('loading');
  publish('ready', 'p');
  await settle();
  assert.ok($('sources').querySelector('input').checked);
  assert.ok($('preview').disabled);
  fail = false;
  $('reload').click();
  await settle();
  assert.ok($('sources').querySelector('input').checked);
  assert.ok(!$('preview').disabled);
});

test('意味照合の記録が増えただけなら比較を残し、条件が変わったら閉じる', async (t) => {
  const ui = setup(t, (path, body) => {
    if (body?.action === 'preview') return { previewId: 'v' };
    if (body?.action === 'providerPreview')
      return {
        confirmation: 'ok',
        analysisId: 'current',
        payload: { model: 'mock' },
        targetPaths: ['a'],
      };
    if (body?.action === 'send') {
      // サーバーと同じく、照合の指示と結果を記録してから返す。
      const path = '/api/implementation';
      ui.handlers[path] = {
        ...ui.handlers[path],
        instructions: [{ id: 'compare' }],
        aiResults: [{ resultId: 'COMPARISON-1' }],
      };
      return {
        status: 'compared',
        comparisonId: 'COMPARISON-1',
        references: [],
        comparison: {
          status: 'clear',
          findings: [],
          candidates: [
            {
              approach: '簡潔にする',
              targets: [{ path: 'a', functionName: 'f' }],
              evidenceIds: ['E1'],
              reason: '理由',
              risk: '低',
              tests: ['確認'],
              recommendation: '推奨',
            },
          ],
        },
      };
    }
  });
  const { $, handlers, calls } = ui;
  const publish = publisher(ui);
  await settle();
  $('implement').click();
  write(ui, '依頼');
  $('targets').querySelector('input').click();
  $('preview').click();
  await settle();
  $('send').click();
  await settle();
  const card = $('comparison').querySelector('article');
  assert.ok(card);
  for (let i = 0; i < 2; i++) {
    publish('loading');
    publish('ready', 'p');
    await settle();
    assert.ok(!$('comparison').hidden);
    assert.equal($('comparison').querySelector('article'), card);
  }
  // 残した候補から、そのまま差分生成の確認へ進める。
  card.querySelector('button').click();
  await settle();
  assert.equal(calls.at(-1).candidateId, 'C1');
  assert.ok(!$('confirmation').hidden);
  handlers['/api/ai-rules'].rules[0].title = '改訂した規約';
  publish('loading');
  publish('ready', 'p');
  await settle();
  assert.ok($('comparison').hidden);
  assert.ok($('confirmation').hidden);
});

test('実装依頼の添付は、復帰を伴わない本文の変更でも確認へ進めず最新を表示する', async (t) => {
  let text = '初版';
  const ui = setup(t, (_, body) => {
    if (body?.action === 'inspect') return { materials: text };
    if (body?.action === 'preview') return { previewId: 'v' };
    if (body?.action === 'providerPreview')
      return {
        confirmation: 'ok',
        analysisId: 'current',
        payload: { model: 'mock', text },
        targetPaths: ['a'],
      };
  });
  const { $, handlers } = ui;
  handlers['/api/ai-rules/instructions?tracked'].choices = [
    { id: 'SPEC-1', kind: '仕様書', title: '仕様' },
  ];
  await settle();
  $('implement').click();
  write(ui, '依頼');
  $('targets').querySelector('input').click();
  $('sources').querySelector('input').click();
  await settle();
  text = '改訂';
  $('preview').click();
  await settle();
  assert.match($('status').textContent, /未送信です/);
  assert.ok($('confirmation').hidden);
  assert.equal($('materials').textContent, '改訂');
  assert.ok($('sources').querySelector('input').checked);
  assert.ok($('targets').querySelector('input').checked);
  $('preview').click();
  await settle();
  assert.ok(!$('confirmation').hidden);
  assert.match($('payload').textContent, /改訂/);
});

test('全ファイルの確認で自分が記録した影響分析は変更と扱わず、別の分析では止める', async (t) => {
  const path = '/api/implementation';
  for (const at of ['復帰なし', '記録の応答前', '記録前の内容の取得中', '記録の応答後', '別の分析']) {
    const gates = {};
    const wait = (key, value) => {
      gates[key] = Promise.withResolvers();
      return gates[key].promise.then(() => value);
    };
    let recording = false;
    let old = false;
    const ui = setup(t, (url, body) => {
      if (body?.action === 'inspect') return { materials: '本文' };
      if (url === path + '/impact') {
        const { handlers } = ui;
        recording = true;
        const before = handlers[path];
        const record = () =>
          (handlers[path] = { ...before, impacts: { a: { id: 'whole', scope: 'all' } } });
        if (at === '記録前の内容の取得中')
          return wait('impact').then(() => record() && { id: 'whole', scope: 'all' });
        record();
        const report = { id: 'whole', scope: 'all' };
        return at === '記録の応答前' ? wait('impact', report) : report;
      }
      if (old && url === path && !body) {
        old = false;
        return wait('old', ui.handlers[path]);
      }
      if (body?.action === 'preview') return { previewId: 'v' };
      if (body?.action === 'providerPreview') {
        const review = {
          confirmation: 'ok',
          analysisId: 'whole',
          payload: { model: 'mock' },
          targetPaths: ['a', 'b'],
        };
        return ['記録の応答後', '別の分析'].includes(at) && !gates.review
          ? wait('review', review)
          : review;
      }
      if (body?.action === 'send')
        return {
          status: 'compared',
          comparisonId: 'COMPARISON-1',
          references: [],
          comparison: { status: 'clear', findings: [], candidates: [] },
        };
    });
    const { $, handlers } = ui;
    handlers['/api/ai-rules'].targets.a = [];
    handlers[path].impacts = {};
    handlers['/api/ai-rules/instructions?tracked'].choices = [
      { id: 'SPEC-1', kind: '仕様書', title: '仕様' },
    ];
    const publish = publisher(ui);
    const resume = async () => {
      publish('loading');
      publish('ready', 'p');
      await settle();
    };
    await settle();
    $('implement').click();
    write(ui, '依頼');
    $('sources').querySelector('input').click();
    await settle();
    $('preview').click();
    await settle();
    assert.ok(recording, at);
    if (at === '記録の応答前') await resume();
    if (at === '記録前の内容の取得中') {
      old = true;
      await resume();
      assert.ok(gates.old);
    }
    if (at === '記録の応答後') await resume();
    if (at === '別の分析') {
      handlers[path] = { ...handlers[path], impacts: { a: { id: 'foreign' } } };
      await resume();
    }
    gates.impact?.resolve();
    await settle();
    gates.old?.resolve();
    gates.review?.resolve();
    await settle();
    await settle();
    assert.ok($('sources').querySelector('input').checked, at);
    assert.equal($('request').value, '依頼', at);
    if (at === '別の分析') {
      assert.match($('status').textContent, /未送信です/, at);
      assert.ok($('confirmation').hidden, at);
      continue;
    }
    assert.ok(!$('confirmation').hidden, at + $('status').textContent);
    assert.match($('impact').textContent, /whole · すべてのファイル/, at);
    $('send').click();
    await settle();
    assert.ok(!$('comparison').hidden, at);
    await resume();
    assert.ok(!$('comparison').hidden, at);
  }
});

// 機密か判断できない記述があり、送信前の確認が必要な画面を用意する。
async function doubtfulUi(t, mode, { send, whole } = {}) {
  const state = { text: '初版' };
  const cautions = [{ place: '質問', line: 1, name: 'password' }];
  const ui = setup(t, (path, body) => {
    if (body?.scope === 'all') {
      const impact = { id: 'current', scope: 'all' };
      ui.handlers['/api/implementation'] = {
        ...ui.handlers['/api/implementation'],
        impacts: { a: impact },
      };
      return impact;
    }
    if (body?.action === 'inspect') return { materials: state.text };
    if (body?.action === 'preview') {
      if (state.offline) return Promise.reject(new TypeError('通信失敗'));
      const materials = body.sourceIds?.length ? state.text : '';
      return { previewId: 'v', materials, confirmation: 'once', traceId: 'x', cautions };
    }
    if (body?.action === 'providerPreview')
      return {
        confirmation: 'ok',
        analysisId: 'current',
        payload: { model: 'mock' },
        targetPaths: ['a'],
        cautions,
      };
    if (body?.action === 'send')
      return (
        send?.() ??
        (mode === 'consult'
          ? { status: 'answered', delivery: 'received', answer: '回答' }
          : { status: 'success', resultId: 'result-a' })
      );
  });
  const { $, handlers, calls } = ui;
  handlers['/api/ai-rules/instructions?tracked'].choices = [
    { id: 'SPEC-1', kind: '仕様書', title: '仕様' },
  ];
  if (whole) handlers['/api/ai-rules'].targets = {};
  await settle();
  $(mode).click();
  write(ui, 'password foobarbaz');
  if (mode === 'implement' && !whole) $('targets').querySelector('input').click();
  $('sources').querySelector('input').click();
  await settle();
  const publish = publisher(ui);
  return {
    ...ui,
    state,
    publish,
    prepare: async () => {
      $('preview').click();
      await settle();
    },
    resume: async () => {
      publish('loading');
      publish('ready', 'p');
      await settle();
    },
    agree: () => mode === 'implement' && $('doubts').querySelector('input').click(),
    submit: async () => {
      (mode === 'consult' ? $('doubts').querySelector('button') : $('send'))?.click();
      await settle();
    },
    sent: () => calls.filter((body) => body.action === 'send'),
  };
}

test('機密の確認に同意した後に本文・資料・設定が変わったら、両モードで同意を取り消して送らない', async (t) => {
  const replace = (ui, path, value) =>
    (ui.handlers[path] = { ...ui.handlers[path], ...value });
  const changes = {
    本文: (ui) => write(ui, 'password foobarbaz2'),
    資料の選択: (ui) => ui.$('tracked').querySelector('input').click(),
    資料の全解除: (ui) => ui.$('extras').querySelector(':scope > button').click(),
    送信先: ({ $, w }) => {
      $('ai').value = $('ai').value === 'Claude' ? 'Codex' : 'Claude';
      $('ai').dispatchEvent(new w.Event('input', { bubbles: true }));
    },
    復帰で資料本文: (ui) => {
      ui.state.text = '改訂';
      return ui.resume();
    },
    復帰で規約: (ui) => {
      replace(ui, '/api/ai-rules', { rules: [{ id: 'r', title: '改訂した規約' }] });
      return ui.resume();
    },
    復帰でTool設定: (ui) => {
      replace(ui, '/api/ai-rules/instructions?tracked', { toolRevision: 5 });
      return ui.resume();
    },
    復帰でCodexの再ログイン: (ui) => {
      replace(ui, '/api/ai-settings', { codexVersion: '別のログイン' });
      return ui.resume();
    },
    復帰で接続: (ui) => {
      replace(ui, '/api/ai-settings', { claudeVersion: '別の接続' });
      return ui.resume();
    },
  };
  for (const mode of ['consult', 'implement'])
    for (const [kind, change] of Object.entries(changes)) {
      const name = mode + '・' + kind;
      const ui = await doubtfulUi(t, mode);
      const { $ } = ui;
      await ui.prepare();
      assert.ok(!$('doubts').hidden, name);
      const old = $('doubts').querySelector('button, input');
      ui.agree();
      await change(ui);
      await settle();
      assert.ok($('doubts').hidden, name);
      assert.ok($('confirmation').hidden, name);
      assert.ok($('send').disabled, name);
      assert.match($('request').value, /foobarbaz/, name);
      if (kind.startsWith('復帰')) {
        assert.ok($('sources').querySelector('input').checked, name);
        assert.match($('status').textContent, /未送信です。.*もう一度押してください/, name);
      }
      // 取り消した確認の操作が残っていても、前の同意では送らない。
      old.click();
      $('send').click();
      await settle();
      assert.equal(ui.sent().length, 0, name);
      // やり直した確認では、前の同意を引き継がない。
      await ui.prepare();
      assert.ok(!$('doubts').hidden, name);
      if (mode === 'implement') assert.ok($('send').disabled, name);
      assert.equal(ui.sent().length, 0, name);
    }
});

test('内容が同じまま復帰したら、両モードで確認の表示と同意を残して送信できる', async (t) => {
  for (const mode of ['consult', 'implement'])
    for (const whole of mode === 'consult' ? [false] : [false, true]) {
      const name = mode + whole;
      const ui = await doubtfulUi(t, mode, { whole });
      const { $, handlers } = ui;
      await ui.prepare();
      ui.agree();
      const control = $('doubts').querySelector('button, input');
      assert.ok(control, name + $('status').textContent);
      // 前回の送信結果と取得の混雑、履歴の追加は、確認した内容に関係しない。
      for (const connection of [{}, { claudeVerified: true }, { busy: true }, {}]) {
        handlers['/api/ai-settings'] = { ...handlers['/api/ai-settings'], ...connection };
        handlers['/api/implementation'] = {
          ...handlers['/api/implementation'],
          instructions: [{ id: JSON.stringify(connection) }],
        };
        ui.publish('loading');
        assert.ok(!$('doubts').hidden, name);
        // 照合が終わるまでは送らない。
        await ui.submit();
        assert.equal(ui.sent().length, 0, name);
        ui.publish('ready', 'p');
        ui.publish('ready', 'p');
        await settle();
        assert.equal($('doubts').querySelector('button, input'), control, name);
        assert.ok(!$('doubts').hidden, name);
        assert.ok($('sources').querySelector('input').checked, name);
        assert.equal($('request').value, 'password foobarbaz', name);
        assert.doesNotMatch($('status').textContent, /未送信です/, name);
      }
      if (mode === 'implement') {
        assert.ok(control.checked, name);
        assert.ok(!$('confirmation').hidden, name);
        assert.match($('payload').textContent, /mock/, name);
      }
      await ui.submit();
      assert.equal(ui.sent().length, 1, name);
      assert.equal(ui.sent()[0].acknowledged, true, name);
    }
});

test('送信の失敗では原因だけを示し、未送信の案内は送っていないときだけ出す', async (t) => {
  for (const mode of ['consult', 'implement']) {
    const answer = Promise.withResolvers();
    const ui = await doubtfulUi(t, mode, { send: () => answer.promise });
    const { $ } = ui;
    const status = () => $('status').textContent;
    ui.state.offline = true;
    await ui.prepare();
    assert.equal(ui.sent().length, 0);
    assert.doesNotMatch(status(), /再送せず|送信済み|送信状態不明/, mode);
    if (mode === 'consult') assert.match(status(), /未送信です。.*もう一度送信/);
    assert.ok($('sources').querySelector('input').checked, mode);

    ui.state.offline = false;
    await ui.prepare();
    ui.agree();
    await ui.submit();
    assert.equal(ui.sent().length, 1, mode);
    // 送った後に見つかった変更は、送信の結果を「未送信」に変えない。
    ui.state.text = '改訂';
    await ui.resume();
    assert.doesNotMatch(status(), /未送信です/, mode);
    answer.resolve({ status: 'failed', failure: 'rate', resultId: 'r', delivery: 'sent' });
    await settle();
    assert.match(status(), /利用量の上限/, mode);
    assert.doesNotMatch(status(), /未送信です/, mode);
    assert.equal($('request').value, 'password foobarbaz', mode);
    assert.ok($('sources').querySelector('input').checked, mode);
    assert.equal(ui.sent().length, 1, mode);
  }
});
