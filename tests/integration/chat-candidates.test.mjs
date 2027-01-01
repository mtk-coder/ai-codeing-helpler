import test from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { envelope, fixture, reply, thinking, answer as patch } from '../helpers/ai-provider.mjs';
import { clear, problem, attachSpec, answer } from '../helpers/chat-candidates.mjs';
import { readProjects, updateProjects } from '../../app/storage/projects.mjs';
import { handle } from '../../app/server/ai-rules.mjs';
import { getAiResult, assertChatCandidateCurrent } from '../../app/core/ai-results.mjs';
import { mockCodex } from '../helpers/codex.mjs';
import { setImmediate as settle } from 'node:timers/promises';

function prepare(t, route = handle, initial) {
  const { c, input, file } = fixture(t, initial);
  const old = process.env.ANTHROPIC_API_KEY;
  process.env.ANTHROPIC_API_KEY = 'synthetic-chat-only';
  t.after(() => {
    if (old === undefined) delete process.env.ANTHROPIC_API_KEY;
    else process.env.ANTHROPIC_API_KEY = old;
  });
  updateProjects(c, (db) => {
    db.selectionRevision ??= 0;
    const p = db.projects[0];
    attachSpec(p);
    p.checklists = [
      { id: 'CHECKLIST-a', purpose: 'implementation', items: [{ id: 'ITEM-a', text: '範囲' }] },
    ];
  });
  const calls = [];
  const post = (
    body,
    respond = () => {
      throw new Error('unexpected send');
    },
  ) =>
    route(
      { c, url: new URL('http://localhost/api/ai-rules/instructions?chat'), method: 'POST', body },
      undefined,
      undefined,
      async (_, options) => {
        calls.push(JSON.parse(options.body));
        const value = await respond();
        return value instanceof Response ? value : reply(value);
      },
    );
  const preview = (request, choice = {}, ai = 'Claude', connection) => {
    const draft = { ...input, ai, request };
    const body = {
      ...draft,
      targetPaths: ['note.txt'],
      action: 'providerPreview',
      chatStage: choice.comparisonId ? 'generate' : 'compare',
      ...choice,
    };
    body.previewId = post({ ...body, action: 'preview' }).previewId;
    const result = connection
      ? route(
          {
            c,
            url: new URL('http://localhost/api/ai-rules/instructions?chat'),
            method: 'POST',
            body,
          },
          undefined,
          undefined,
          undefined,
          connection,
        )
      : post(body);
    assert.doesNotMatch(
      JSON.stringify(result),
      /selectionRevision|snapshot|原本を送信しない|synthetic-chat-only/,
    );
    return { ...body, action: 'send', approved: true, confirmation: result.confirmation };
  };
  const switchBack = () => {
    for (const id of ['PROJECT-b', 'PROJECT-a'])
      updateProjects(c, (db) => {
        db.activeProjectId = id;
        db.selectionRevision++;
      });
  };
  return { post, preview, c, file, calls, switchBack };
}

test('根拠収集がない構成はプレビュー前に停止する', async (t) => {
  // Node 22.13 でも現行のモジュールキャッシュを汚さず、根拠収集だけがない構成を作る。
  const app = fileURLToPath(new URL('../../app', import.meta.url));
  const copy = mkdtempSync(join(tmpdir(), 'chat-missing-'));
  t.after(() => rmSync(copy, { recursive: true, force: true, maxRetries: 5 }));
  const missing = join(app, 'services/consistency/chat-evidence.mjs');
  cpSync(app, copy, { recursive: true, filter: (path) => path !== missing });
  const { handle: withoutEvidence } = await import(pathToFileURL(join(copy, 'server/ai-rules.mjs')));
  const { preview, calls } = prepare(t, withoutEvidence);
  assert.throws(() => preview('短くする'), /未導入/);
  assert.equal(calls.length, 0);
});

test(
  '矛盾・曖昧・不足・旧世代・遅延応答は差分化できず、再照合後だけ生成できる',
  async (t) => {
    const { post, preview, c, calls, switchBack } = prepare(t);
    for (const status of ['conflict', 'ambiguous', 'insufficient']) {
      const compared = await post(preview(status), () => problem(status));
      assert.equal(compared.comparison.status, status);
      assert.throws(() =>
        preview(status, { comparisonId: compared.comparisonId, candidateId: 'C1' }),
      );
    }
    const stale = preview('旧確認');
    switchBack();
    assert.throws(() => post(stale));
    const delayed = await post(preview('応答待ち'), () => {
      switchBack();
      return clear;
    });
    assert.equal(delayed.status, 'invalid');
    assert.equal(delayed.failure, 'stale');
    assert.equal(Object.hasOwn(delayed, 'unverified'), false);
    const rejected = readProjects(c).projects[0];
    assert.equal(getAiResult(rejected, delayed.resultId), undefined);
    const stored = rejected.aiResults.find((row) => row.resultId === delayed.resultId);
    assert.equal(stored.failure, 'stale');
    assert.equal(Object.hasOwn(stored, 'text') || Object.hasOwn(stored, 'unverified'), false);
    const request = '表示を変更';
    const first = await post(preview(request), () => clear);
    const choice = { comparisonId: first.comparisonId, candidateId: 'C1' };
    const staleChoice = preview(request, choice);
    assert.throws(() => post({ ...staleChoice, candidateId: 'C2' }));
    assert.throws(() => preview('別の依頼', choice));
    switchBack();
    assert.throws(() => post(staleChoice));
    assert.throws(() => preview(request, choice));
    const current = await post(preview(request), () => clear);
    assert.doesNotMatch(JSON.stringify(current), /selectionRevision|snapshot|原本を送信しない/);
    const generation = preview(request, { ...choice, comparisonId: current.comparisonId });
    const result = await post(generation, () => answer(patch.patch, ['変更理由']));
    assert.equal(result.status, 'success');
    assert.equal(calls.length, 7);
    assert.doesNotMatch(
      JSON.stringify(calls),
      /selectionRevision|snapshot|原本を送信しない|synthetic-chat-only/,
    );
    assert.doesNotMatch(JSON.stringify(calls.at(-1)), /別案の表現/);
    const ids = { projectId: 'PROJECT-a', resultId: result.resultId };
    const db = readProjects(c);
    const match = assertChatCandidateCurrent(db, ids);
    assert.equal(match.candidateId, 'C1');
    assert.equal(match.snapshot.evidence[1].itemId, 'ITEM-a');
    assert.equal(match.snapshot.evidence[1].checklistId, 'CHECKLIST-a');
    const additional = '前案の文脈\n変更理由\n\n追加指示\n文言を修正';
    assert.throws(() =>
      preview(additional, { comparisonId: current.comparisonId, candidateId: 'C1' }),
    );
    const reconsidered = await post(preview(additional), () => clear);
    const additionalAnswer = await post(
      preview(additional, { comparisonId: reconsidered.comparisonId, candidateId: 'C1' }),
      () => answer(patch.patch, ['追加対応']),
    );
    assert.equal(additionalAnswer.status, 'success');
    for (const mutate of [
      (p) => delete p.aiResults.at(-1).toolReport,
      (p) => p.aiResults.at(-1).toolReport.results.pop(),
      (p) => (p.aiResults.at(-1).toolReport.results[0].status = 'failed'),
      (p) => (p.impacts['TASK-a'].direct = []),
      (p) => delete p.aiResults.at(-1).evidenceRequired,
      (p) => (p.aiResults.at(-1).candidateId = 'C2'),
      (p) => (p.aiResults.at(-1).chatBlocks[0].reason = '別の理由'),
      (p) => (p.aiResults.at(-2).comparison.status = 'ambiguous'),
      (p) => (p.documents[0].content = '改訂'),
      (p) => (p.checklists[0].id = '同一項目の別表'),
      (p) => delete p.aiResults.at(-2).snapshot.selectionRevision,
    ]) {
      const copy = structuredClone(db);
      mutate(copy.projects[0]);
      assert.throws(() => assertChatCandidateCurrent(copy, ids));
    }
    const p = structuredClone(db.projects[0]);
    for (const field of [
      'chatStage',
      'comparisonId',
      'candidateId',
      'chatBlocks',
      'seal',
      'evidenceRequired',
    ])
      delete p.aiResults.at(-1)[field];
    assert.throws(() => getAiResult(p, result.resultId));
    switchBack();
    assert.throws(() => assertChatCandidateCurrent(readProjects(c), ids));
  },
);

test('模擬Codexの会話で2回の明示確認と選択案の応答を検証する', async (t) => {
  const { preview, c } = prepare(t);
  const options = { answer: clear };
  const { client, calls } = mockCodex(options);
  await client.settings('login');
  await settle();
  assert.equal((await client.settings()).state, 'ready');
  const send = (body) =>
    handle(
      { c, method: 'POST', url: new URL('http://localhost/api/ai-rules/instructions?chat'), body },
      undefined,
      undefined,
      undefined,
      client,
    );
  const compare = preview('修正', {}, 'Codex', client);
  assert.ok(!calls.some((c) => c.method === 'turn/start'));
  const { comparisonId } = await send(compare);
  const input = preview('修正', { comparisonId, candidateId: 'C1' }, 'Codex', client);
  options.answer = answer(patch.patch, ['変更']);
  assert.equal((await send(input)).status, 'success');
  const turns = calls.filter((c) => c.method === 'turn/start');
  assert.equal(turns.length, 2);
  assert.doesNotMatch(
    JSON.stringify(turns),
    /selectionRevision|snapshot|原本を送信しない|別案の表現/,
  );
  await client.settings('logout');
});

test(
  'Codexでも明示照合の範囲を確認し、根拠・対象ファイルの改訂で生成を拒否する',
  async (t) => {
    const { post, preview, c, file, calls } = prepare(t);
    const fake = { ticket: () => 'mock', ready: true };
    preview('照合のみ', {}, 'Codex', fake);
    const { comparisonId } = await post(preview('編集'), () => clear);
    const generate = () => preview('編集', { comparisonId, candidateId: 'C1' });
    const confirmed = generate();
    updateProjects(c, (db) => {
      db.projects[0].documents[0].content = '別の仕様';
    });
    assert.throws(() => post(confirmed));
    assert.throws(generate);
    updateProjects(c, (db) => {
      db.projects[0].documents[0].content = '見出しを短くする';
    });
    writeFileSync(file, 'changed');
    assert.throws(() => post(confirmed));
    assert.throws(generate);
    assert.equal(calls.length, 1);
  },
);

test('必須オフ・送信中の変更・意味不一致とテスト失敗は承認不可、未設定の設計は任意', async (t) => {
  const { post, preview, c, calls } = prepare(t);
  const change = (revision, disabled, tests = []) =>
    updateProjects(c, (db) => {
      db.projects[0].toolSettings = { revision, disabled, tests };
    });
  for(const name of ['get_files','get_viewpoints','get_template','get_task','search_spec','get_rules']){
    change(1,[name]);
    assert.throws(()=>preview('実装'),/Tool設定/);
  }
  change(1,['get_history']);
  assert.throws(()=>preview('前案の文脈\n旧理由\n\n追加指示\n変更'),/Tool設定/);
  change(1, ['check_consistency']);
  assert.throws(() => preview('停止'), /Tool設定/);
  assert.equal(calls.length, 0);
  change(2, ['search_design']);
  const stale = await post(preview('再設定'), () => {
    change(3, ['get_scope']);
    change(4, []);
    return clear;
  });
  assert.equal(stale.status, 'invalid');
  change(5, ['compare_design'], [{ taskId: 'TASK-a', path: 'note.txt', exportName:'multiply',input:3,expected:6 }]);
  const request = '編集してテスト';
  const { comparisonId } = await post(preview(request), () => clear);
  const bad = answer(patch.patch.replace('+updated','+export function multiply(x) { return x + 2; }'), ['変更']);
  bad.blocks[0].checks[0] = { ok: false, difference: '保存できない', fix: '保存を追加' };
  const result = await post(preview(request, { comparisonId, candidateId: 'C1' }), () => bad);
  assert.equal(result.checksPassed, false);
  const db = readProjects(c);
  const checks = db.projects[0].aiResults.at(-1).toolReport.results;
  assert.deepEqual(
    checks.filter((r) => r.status === 'failed').map((r) => r.name),
    ['compare_spec', 'run_tests'],
  );
  assert.throws(() =>
    assertChatCandidateCurrent(db, { projectId: 'PROJECT-a', resultId: result.resultId }),
  );
});

test('関数の自己申告に依存せず、宣言外の実差分を検出する', async (t) => {
  const allowed = 'function allowed(){return 1;}';
  const forbidden = 'function forbidden(){return 2;}';
  const initial = allowed + '\n' + forbidden + '\n';
  const { post, preview, c } = prepare(t, handle, initial);
  const choice = structuredClone(clear);
  choice.candidates[0].targets[0].functionName = 'allowed';
  for (const valid of [false, true]) {
    const request = '関数の変更 ' + valid;
    const { comparisonId } = await post(preview(request), () => choice);
    const diff = 'diff --git a/note.txt b/note.txt\n--- a/note.txt\n+++ b/note.txt\n@@ -1,2 +1,2 @@\n' +
      (valid ? '-' + allowed + '\n+' + allowed.replace('1','3') + '\n ' + forbidden :
        ' ' + allowed + '\n-' + forbidden + '\n+' + forbidden.replace('2','99')) + '\n';
    const result = answer(diff, ['変更']);
    result.blocks[0].functionName = 'allowed';
    const response = await post(preview(request, { comparisonId, candidateId: 'C1' }), () => result);
    assert.equal(response.checksPassed, valid);
    const db = readProjects(c);
    const report = db.projects[0].aiResults.at(-1).toolReport;
    assert.equal(report.results.find((r) => r.name === 'check_scope').status, valid ? 'passed' : 'failed');
    if (!valid) assert.throws(() => assertChatCandidateCurrent(db, {projectId:'PROJECT-a',resultId:response.resultId}));
  }
});

test('セキュリティの実装依頼を思考付き応答で照合・生成し、制限後は同じ内容で送り直せる', async (t) => {
  const { post, preview, c, calls } = prepare(t, handle, 'const token = req.headers.token;\n');
  const request = 'ログインの認証とパスワード検証の脆弱性を直し、token の期限切れを拒否する';
  const respond = (value) => () =>
    envelope([thinking, { type: 'text', text: JSON.stringify(value) }]);
  const limited = await post(preview(request), () => new Response('', { status: 429 }));
  assert.equal(limited.status, 'failed');
  assert.equal(limited.failure, 'rate');
  const refused = await post(preview(request), () => envelope([], 'refusal'));
  assert.equal(refused.status, 'invalid');
  assert.equal(refused.failure, 'refused');
  assert.equal(Object.hasOwn(refused, 'unverified'), false);
  // 受け付けられた依頼は、これまでどおり同じ内容を重複送信しない。
  assert.throws(() => preview(request), /送信手続き済み/);

  const security = structuredClone(clear);
  security.candidates[0].reason = '認証の前にトークンの期限を検証する';
  const compared = await post(preview(request + '。'), respond(security));
  assert.equal(compared.status, 'compared');
  const choice = { comparisonId: compared.comparisonId, candidateId: 'C1' };
  const busy = await post(preview(request + '。', choice), () => new Response('', { status: 529 }));
  assert.equal(busy.failure, 'overloaded');
  const diff = patch.patch
    .replace('-initial', '-const token = req.headers.token;')
    .replace('+updated', '+const token = verifyToken(req.headers.token);');
  const generated = await post(
    preview(request + '。', choice),
    respond(answer(diff, ['期限切れの token を拒否し、認証を通さない'])),
  );
  assert.equal(generated.status, 'success');
  assert.equal(calls.length, 5);
  for (const { system } of calls)
    assert.match(system, /利用者がこのツールに登録した開発案件.*安全の保証は不要/);
  assert.deepEqual(
    readProjects(c).projects[0].aiResults.map((r) => r.failure ?? r.status),
    ['rate', 'refused', 'compared', 'overloaded', 'success'],
  );
  assert.throws(() => preview('password=hidden を直す'), /秘密情報/);
  assert.equal(calls.length, 5);
});

test('実装依頼は機密の値を送らず、判断できない値は確認した場合だけ送る', async (t) => {
  const { post, preview, calls } = prepare(t);
  for (const text of [
    'Password for admin: hunter2x9',
    'パスワード\nhunter2x9',
    'password: |\n  hunter2x9',
    'Server=db;Password=MySecretPassword;User=app',
    'DB_PASSWORD=Secure@2024',
    'user,password\nadmin,hunter2x9',
  ])
    assert.throws(() => preview(text), /伏せ字/);
  // 以前は通過していた形。停止するか、確認なしの送信を拒否する。
  const mixed = 'Kx7v' + 'Q2mZ';
  for (const text of [
    'パスワード（本番）: 12345678',
    'Password for admin: correcthorse',
    'Password = MySecretPassword;',
    '<key>api_key</key>\n<string>' + mixed + '</string>',
    '// token for CI\nconst t = "' + mixed + '";',
    '- value: ' + mixed + '\n  name: DB_PASSWORD',
    // 数字・大小の混在・記号を含む値は、場所や表、単語と年の形でも確認に回す。
    'パスワードを DhipbJBJyHDu' + 'vVIx/SHqZaUl に変えました',
    "await page.fill('#password', 'VdRpXxOCTKeN" + "HsV/rjZRSUqP');",
    'パスワードは下表のとおりです。\n\n| 環境 | 利用者 | 値 |\n|---|---|---|\n| 開発 | dev | 別途 |\n| 検証 | stg | 別途 |\n| 本番 | admin | Summer2024 |',
    'パスワードを 4821-3377-9910 に変えました',
    // 語の隣の行、文の途中、3桁区切りの数字、末尾が == の鍵も確認に回す。
    '管理者パスワードの件です。\n検証環境では Kx7v/' + 'Q2mZ を使ってください。',
    '1. tanaka / Summer' + '73! を入力\n2. パスワード誤りと出る',
    'パスワードを 482-133-907 に変えました',
    'API_KEY の値\nnFq8ZkVtXw3L' + 'rPaYbHcD2g==',
    "CREATE USER app IDENTIFIED WITH caching_sha2_password BY 'release-2024';",
  ]) {
    let doubtful;
    try {
      doubtful = preview('初期値を直す\n' + text);
    } catch (error) {
      assert.match(error.message, /伏せ字/);
      continue;
    }
    const { cautions } = post({ ...doubtful, action: 'providerPreview' });
    assert.ok(cautions?.length, text);
    assert.throws(() => post(doubtful), /判断できない/);
  }
  assert.equal(calls.length, 0);
  const many = Array.from({ length: 25 }, (_, i) => 'password kxvqm' + String.fromCharCode(97 + i));
  const listed = post({ ...preview(many.join('\n')), action: 'providerPreview' });
  assert.equal(listed.cautions.length, 20);
  assert.equal(listed.moreCautions, 5);
  assert.doesNotMatch(JSON.stringify(listed), /kxvqm/);
  // 1つの語に続くすべての候補を、全角も含めて伏せ、それぞれの行を示す。
  for (const [text, lines, values] of [
    ['user,password\na,4821\nb,5930\nc,7712', [2, 3, 4], /4821|5930|7712/],
    ['暗証番号は本番が 4821、検証が 5930 です', [1], /4821|5930/],
    ['暗証番号は ４８２１ です', [1], /４８２１|4821/],
    ['Password for admin: horse[batt#le', [1], /horse|batt|#le/],
  ]) {
    const { cautions, payload } = post({ ...preview(text), action: 'providerPreview' });
    assert.deepEqual(cautions.map((row) => row.line), lines);
    assert.doesNotMatch(JSON.stringify([cautions, payload]), values);
  }
  const body = preview('初期値を直す\npassword foobarbaz');
  const shown = post({ ...body, action: 'providerPreview' });
  assert.deepEqual(shown.cautions, [{ place: '依頼文', line: 2, name: 'password' }]);
  assert.doesNotMatch(JSON.stringify(shown), /foobarbaz/);
  assert.match(JSON.stringify(shown.payload), /password ●●●●/);
  assert.throws(() => post(body), /判断できない/);
  assert.equal(calls.length, 0);
  await post({ ...body, acknowledged: true }, () => clear);
  assert.equal(calls.length, 1);
  assert.match(calls[0].messages[0].content, /password foobarbaz/);
});

test('実装依頼は選択ファイルにある機密の値も送らない', async (t) => {
  const { preview, calls } = prepare(t, handle, 'user,password\nadmin,hunter2x9\n');
  assert.throws(() => preview('見出しを直す'));
  assert.equal(calls.length, 0);
});

test('確認後に資料・規約・接続が変わった実装依頼を送信しない', async (t) => {
  const { post, preview, c, calls } = prepare(t);
  const edit = (change) => () => updateProjects(c, (db) => change(db.projects[0]));
  for (const change of [
    edit((p) => (p.documents[0].content += '改訂')),
    edit((p) => (p.aiRules.rules[0].text += '改訂')),
    () => (process.env.ANTHROPIC_API_KEY = 'synthetic-chat-other'),
  ]) {
    const confirmed = preview('編集');
    change();
    assert.throws(() => post(confirmed));
  }
  assert.equal(calls.length, 0);
  assert.equal((await post(preview('編集'), () => clear)).status, 'compared');
  assert.equal(calls.length, 1);
});
