import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { setup } from '../../helpers/review.mjs';
import { reply } from '../../helpers/ai-provider.mjs';
import { server } from '../../../app/server/web.mjs';
import { handle } from '../../../app/server/uml.mjs';
import { readProjects, updateProjects } from '../../../app/storage/projects.mjs';
import { phaseGate } from '../../../app/services/tasks/phase-gate.mjs';
import { settings } from '../../../app/services/review/tools.mjs';

const ok = { status: 'ok', mermaid: 'classDiagram\n  class A', missing: [] };
function registry(t) {
  const { repo, aux } = setup(t);
  const c = { root: repo, dir: aux };
  const documents = [
    { type: 'SPEC', id: 'SPEC-a', title: '元仕様', content: '仕様の条件' },
    { type: 'DESIGN', id: 'DESIGN-a', title: '設計', content: '設計の条件' },
  ].map((row) => ({ ...row, specIds: ['SPEC-a'], sourceIds: [] }));
  updateProjects(c, (db) => {
    db.projects = ['A', 'B'].map((id) => ({
      id,
      name: id,
      directory: repo,
      links: [],
      defaults: {},
      records: id === 'A' ? documents.map(({ id, title, specIds }) => ({ id, title, specIds })) : [],
      documents: id === 'A' ? documents : [],
    }));
    db.activeProjectId = 'A';
  });
  const disable = (...disabled) =>
    updateProjects(c, (db) => settings(db, { ...settings(db), disabled }));
  return { c, disable };
}
function claude(t) {
  const original = process.env.ANTHROPIC_API_KEY;
  process.env.ANTHROPIC_API_KEY = 'synthetic-uml-key';
  t.after(() => {
    if (original === undefined) delete process.env.ANTHROPIC_API_KEY;
    else process.env.ANTHROPIC_API_KEY = original;
  });
}

test('HTTPで登録・更新・削除し、別案件と古い版を拒否する', async (t) => {
  const { c } = registry(t);
  let base;
  t.mock.method(console, 'log', (line) => {
    base = new URL(line.slice('Dashboard: '.length));
  });
  const srv = server(c, 0);
  t.after(() => srv.close());
  await once(srv, 'listening');
  const headers = {
    Authorization: 'Bearer ' + base.hash.slice(1),
    Origin: base.origin,
    'Content-Type': 'application/json',
  };
  const call = async (body, status = 200, opts = headers) => {
    const response = await fetch(new URL('/api/uml' + (body ? '' : '?projectId=A'), base), {
      headers: opts,
      ...(body ? { method: 'POST', body: JSON.stringify({ projectId: 'A', ...body }) } : {}),
    });
    assert.equal(response.status, status);
    return response.json();
  };
  const page = await fetch(new URL('/uml', base));
  assert.match(page.headers.get('content-security-policy'), /style-src 'self'; connect-src 'self'/);
  assert.doesNotMatch(page.headers.get('content-security-policy'), /unsafe|frame-src|worker-src|blob|data:/);
  const before = await call();
  assert.deepEqual([before.kinds.length, before.diagrams, before.enabled], [8, [], true]);
  const row = await call({ action: 'create', kind: 'class' });
  const next = await call({ action: 'update', id: row.id, revision: row.revision, content: '図'.repeat(50000) });
  await call({ action: 'update', id: row.id, revision: row.revision, content: '古い' }, 409);
  await call({ action: 'create', kind: 'class', projectId: 'B' }, 409);
  await call({ action: 'create', kind: 'class' }, 403, { ...headers, Authorization: '' });
  await call({ action: 'create', kind: 'class' }, 403, { ...headers, Origin: 'https://x.invalid' });
  assert.deepEqual((await call()).diagrams, [next]);
  await call({ action: 'delete', id: row.id, revision: next.revision });
  assert.deepEqual((await call()).diagrams, []);
});

test('UMLの有無で工程の完了チェックは変わらない', async (t) => {
  const { c } = registry(t);
  const gate = () => JSON.stringify(phaseGate(readProjects(c).projects[0]));
  const before = gate();
  await handle({
    c,
    method: 'POST',
    url: new URL('http://localhost/api/uml'),
    body: { projectId: 'A', action: 'create', kind: 'usecase' },
  });
  assert.equal(gate(), before);
});

function generator(t, answer = ok, connection) {
  const { c, disable } = registry(t);
  const calls = [];
  const url = new URL('http://localhost/api/uml');
  const view = () =>
    handle({ c, method: 'GET', url: new URL('http://localhost/api/uml?projectId=A') });
  const post = async (body) =>
    handle(
      { c, method: 'POST', url: new URL(url + '/generate'), body },
      {
        connection,
        request: async (_, options) => {
          calls.push(JSON.parse(options.body));
          return typeof answer === 'function' ? answer() : reply(answer);
        },
      },
    );
  const prepare = async (change = {}) => {
    const body = {
      projectId: 'A',
      version: (await view()).version,
      provider: 'Claude',
      kind: 'class',
      sourceIds: ['SPEC-a', 'DESIGN-a'],
      ...change,
    };
    const preview = await post({ ...body, action: 'preview' });
    return { body, preview, send: { ...body, action: 'send', approved: true, confirmation: preview.confirmation } };
  };
  return { c, disable, calls, view, post, prepare };
}

test('入力が空でも仕様と設計から生成し、確認した内容だけを1回送って保存しない', async (t) => {
  claude(t);
  const { c, calls, post, prepare } = generator(t);
  const before = readProjects(c);
  const { preview, send, body } = await prepare();
  assert.equal(calls.length, 0);
  assert.match(preview.payload.messages[0].content, /仕様の条件.*設計の条件/);
  assert.doesNotMatch(JSON.stringify(preview), /synthetic-uml-key/);
  await assert.rejects(post({ ...send, approved: false }), /承認/);
  await assert.rejects(post(send));
  const fresh = await prepare();
  await assert.rejects(post({ ...fresh.send, request: '差し替え' }));
  const again = await prepare();
  assert.deepEqual(await post(again.send), ok);
  await assert.rejects(post(again.send));
  assert.deepEqual(calls, [again.preview.payload]);
  assert.deepEqual(readProjects(c), before);
  await assert.rejects(post({ ...body, action: 'preview', projectId: 'B' }), /変わりました/);
});

test('材料がない・Tool単位のオフ・機密の疑いでは送信前に止める', async (t) => {
  claude(t);
  const { disable, calls, view, post, prepare } = generator(t);
  await assert.rejects(prepare({ sourceIds: [] }), /材料がありません/);
  await prepare({ sourceIds: [], request: '会員と注文' });
  await assert.rejects(prepare({ request: 'password=Zx9-Qw7!Lm3' }), /秘密情報/);
  await assert.rejects(prepare({ kind: 'other' }), /種類/);
  await assert.rejects(prepare({ sourceIds: ['SPEC-b'] }), /見つかりません/);
  const old = await prepare();
  disable('search_design');
  const state = await view();
  assert.deepEqual(state.sources.map(({ id, allowed }) => [id, allowed]), [
    ['SPEC-a', true],
    ['DESIGN-a', false],
  ]);
  assert.equal(state.sources[1].title, undefined);
  await assert.rejects(post(old.send));
  await assert.rejects(prepare(), /search_design がオフ/);
  await prepare({ sourceIds: ['SPEC-a'] });
  disable('generate_uml');
  assert.equal((await view()).enabled, false);
  await assert.rejects(prepare(), /generate_uml がオフ.*Tool設定/);
  assert.equal(calls.length, 0);
});

test('判断できない記述は、確認した印がなければサーバーでも送らず、伏せるのは画面の写しだけ', async (t) => {
  claude(t);
  const { calls, post, prepare } = generator(t);
  const word = ['harbor', 'lantern'].join('');
  const request = 'パスワード ' + word + ' を使う';
  const first = await prepare({ request });
  assert.equal(first.preview.cautions.length, 1);
  assert.match(JSON.stringify(first.preview.payload), /●●●●/);
  assert.ok(!JSON.stringify(first.preview).includes(word));
  for (const acknowledged of [undefined, false, 'true']) {
    const { send } = await prepare({ request });
    await assert.rejects(post({ ...send, acknowledged }), /機密かどうかを判断できない/);
  }
  assert.equal(calls.length, 0);
  assert.deepEqual(await post({ ...(await prepare({ request })).send, acknowledged: true }), ok);
  assert.ok(JSON.stringify(calls[0]).includes(word));
});

test('generate_umlの切り替えは、古い設定画面と確認済みの送信を無効にし、検査の設定は変えない', async (t) => {
  claude(t);
  const { c, disable, calls, view, post, prepare } = generator(t);
  const old = await prepare();
  const stale = settings(readProjects(c));
  const checks = readProjects(c).projects[0].toolSettings;
  disable('generate_uml');
  disable();
  // 元のオンに戻しても版は進む。
  assert.notEqual((await view()).version, old.body.version);
  await assert.rejects(post(old.send), /変わりました/);
  assert.throws(() => updateProjects(c, (db) => settings(db, { ...stale, disabled: [] })));
  assert.deepEqual(readProjects(c).projects[0].toolSettings?.revision, checks?.revision);
  assert.equal(calls.length, 0);
});

test('不正な応答・拒否・混雑・作成中の資料変更を結果として採用しない', async (t) => {
  claude(t);
  let answer;
  const { c, post, prepare } = generator(t, () => answer());
  for (const value of [
    { ...ok, extra: 1 },
    { ...ok, mermaid: '' },
    { ...ok, missing: ['x'.repeat(1201)] },
    { ...ok, mermaid: ['Zx9Qw7Lm3Tn5', 'api_key'].reverse().join(' = ') },
    { status: 'insufficient', mermaid: '', missing: [] },
    { status: 'insufficient', mermaid: 'classDiagram', missing: ['x'] },
  ]) {
    answer = () => reply(value);
    await assert.rejects(post((await prepare()).send), /作成できませんでした/);
  }
  answer = () => new Response('', { status: 529 });
  await assert.rejects(post((await prepare()).send), /混雑/);
  const lacking = { status: 'insufficient', mermaid: '', missing: ['登場人物'] };
  answer = () => reply(lacking);
  assert.deepEqual(await post((await prepare()).send), lacking);
  answer = () => {
    updateProjects(c, (db) => {
      db.projects[0].documents[0].content += '更新';
    });
    return reply(ok);
  };
  await assert.rejects(post((await prepare()).send), /作成中に/);
});

test('Codexは接続の照合と応答の検証を通し、未接続なら案内する', async (t) => {
  let session = 'one';
  const connection = {
    ready: true,
    ticket: () => session,
    async send(reserve) {
      const { payload, validate } = reserve();
      assert.match(payload.text, /仕様の条件/);
      return { result: { status: 'success', text: validate(JSON.stringify(ok)) } };
    },
  };
  const { post, prepare } = generator(t, ok, connection);
  const old = await prepare({ provider: 'Codex' });
  session = 'two';
  await assert.rejects(post(old.send));
  assert.deepEqual(await post((await prepare({ provider: 'Codex' })).send), ok);
  connection.ready = false;
  await assert.rejects(prepare({ provider: 'Codex' }), /ログイン/);
});
