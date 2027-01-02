import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { frontPage, root } from '../../../helpers/front.mjs';

test('表示名を保存した場所に結果を示し、失敗しても入力を残す', async (t) => {
  const html = readFileSync(new URL('pages/settings/settings.html', root), 'utf8');
  const dom = frontPage(t, html);
  const byId = (id) => dom.window.document.getElementById(id);
  assert.match(
    byId('profile-settings').textContent,
    /本人確認はしていません.*「名前なし」.*AI への相談や依頼には送りません/s,
  );
  const sent = [];
  let reply = { displayName: null, limit: 50 };
  t.mock.method(globalThis, 'fetch', async (path, options) => {
    assert.equal(path, '/api/display-name');
    if (options.body) sent.push(JSON.parse(options.body));
    if (reply instanceof Error) throw reply;
    const { status = 200, ...data } = reply;
    return Response.json(data, { status });
  });
  const settle = async () => {
    for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve));
  };
  await import(new URL('pages/settings/profile.js', root));
  await settle();
  // OS や Git の名前を候補として入れない。
  assert.equal(byId('display-name').value, '');
  assert.match(byId('current-name').textContent, /未設定/);
  const submit = async (value) => {
    byId('display-name').value = value;
    byId('profile').dispatchEvent(new dom.window.Event('submit', { cancelable: true }));
    await settle();
  };
  reply = { displayName: '田中', limit: 50 };
  await submit(' 田中 ');
  assert.deepEqual(sent, [{ displayName: ' 田中 ' }]);
  assert.equal(byId('display-name').value, '田中');
  assert.equal(byId('current-name').textContent, '田中');
  assert.match(byId('name-status').textContent, /「田中」と残します/);
  reply = { status: 409, error: '表示名は50文字以内の1行で入力してください。' };
  await submit('長い名前');
  assert.equal(byId('display-name').value, '長い名前');
  assert.equal(byId('current-name').textContent, '田中');
  assert.equal(byId('name-status').dataset.state, 'error');
  reply = new Error('切断');
  await submit('長い名前');
  assert.match(byId('name-status').textContent, /結果を確認できません/);
  reply = { displayName: null, limit: 50 };
  await submit('');
  assert.match(byId('name-status').textContent, /名前なしで記録します/);
  assert.equal(byId('save-name').disabled, false);
});
