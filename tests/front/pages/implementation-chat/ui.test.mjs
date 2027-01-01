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
const source = file('ui.js')
  .replace(/^import .*;/, 'const request=window.request;')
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
  $('sources').querySelector(':checked').click();
  $('reload').click();
  await flush();
  late.resolve({ materials: '旧本文' });
  await flush();
  assert.equal(calls.length, 2);
  assert.equal($('sources').querySelector(':checked'), null);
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
    assert.equal($('sources').querySelector(':checked'), null, state);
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
  $('sources').querySelector(':checked').click();
  assert.ok(!$('preview').disabled);
  publish('loading', '');
  assert.ok($('preview').disabled);
  $('preview').click();
  publish('ready', 'p');
  await flush();
  assert.equal($('request').value, '保持する質問');
  assert.equal($('sources').querySelector(':checked'), null);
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
  const trace = 'check_traceability', local = 'generate_test_cases';
  const gate = 'check_phase_gate';
  for (const disabled of [[], [trace], [local], [gate], [trace, local], [trace, local, gate], [trace, local, gate, 'get_task']]) {
    const { $, w, handlers, calls } = setup(t);
    handlers['/api/ai-rules'].disabledTools = disabled;
    await flush();
    $('implement').click();
    $('request').value = '依頼';
    $('request').dispatchEvent(new w.Event('input', { bubbles: true }));
    $('targets').querySelector('input').click();
    await flush();
    assert.equal($('preview').disabled, disabled.includes('get_task'));
    assert.doesNotMatch($('missing').textContent, /check_traceability|generate_test_cases|check_phase_gate/);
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
