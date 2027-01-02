import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { frontPage, root } from '../../../helpers/front.mjs';
import { versionLimits } from '../../../../app/storage/versions.mjs';

const secrets = { rows: [], more: 0, unread: 0, complete: true };

test('確認してから作り、結果・失敗・取消をその場に示す', async (t) => {
  const dom = frontPage(t, readFileSync(new URL('pages/settings/settings.html', root), 'utf8'));
  const byId = (id) => dom.window.document.getElementById(id);
  const sent = [];
  let reply,
    broken = [];
  t.mock.method(globalThis, 'fetch', async (path, options) => {
    if (!options.body) return Response.json({ data: 'C:\\home', steps: ['終了する', '戻す'] });
    const body = JSON.parse(options.body);
    if (body.action === 'broken') return Response.json({ rows: broken });
    sent.push(body);
    during = [byId('backup-status').textContent, dom.window.document.activeElement.id];
    const { status = 200, ...data } = reply;
    return Response.json(data, { status });
  });
  let during;
  const press = async (id) => {
    byId(id).click();
    for (let i = 0; i < 20 && byId('backup-choose').disabled; i++)
      await new Promise((resolve) => setImmediate(resolve));
  };
  assert.ok(byId('backup-choose').disabled, '読み込むまで操作できない');
  const { secretNotes, size } = await import('../../../../front/pages/settings/backup.js');
  for (let i = 0; i < 20 && byId('backup-choose').disabled; i++)
    await new Promise((resolve) => setImmediate(resolve));
  assert.equal(byId('backup-steps').children.length, 2);

  reply = { status: 409, error: 'フォルダが見つかりません。' };
  await press('backup-choose');
  assert.equal(byId('backup-status').textContent, 'フォルダが見つかりません。');
  assert.equal(byId('backup-status').dataset.state, 'error');
  assert.ok(byId('backup-check').hidden);

  const preview = {
    folder: 'D:\\控え',
    confirmation: 'one',
    bytes: 2048,
    free: null,
    unfinished: 1,
    inGit: true,
    projects: 2,
    attachments: 3,
    secrets: { ...secrets, rows: [{ project: 'A', area: 'タスク', likely: 1, possible: 0 }] },
  };
  reply = preview;
  await press('backup-choose');
  assert.equal(byId('backup-check').hidden, false);
  assert.match(byId('backup-plan').textContent, /D:\\控え.*2 案件、添付 3 件.*2\.0 KB/);
  assert.match(byId('backup-notes').textContent, /Git が管理するフォルダ.*未完成の控え.*「A」のタスク/);
  assert.equal(dom.window.document.activeElement, byId('backup-create'));

  reply = { status: 409, error: '空き容量が足りません。' };
  await press('backup-create');
  assert.deepEqual(sent.at(-1), { action: 'create', folder: 'D:\\控え', confirmation: 'one' });
  assert.ok(byId('backup-check').hidden);
  assert.ok(byId('backup-result').hidden);
  assert.match(byId('backup-status').textContent, /空き容量/);

  reply = preview;
  await press('backup-choose');
  reply = {
    path: 'D:\\控え\\案件の控え-20270102-030405',
    createdAt: '2027-01-02T03:04:05.000Z',
    bytes: 3 * 1024 * 1024,
    projects: 2,
    attachments: 3,
    secrets,
  };
  await press('backup-create');
  assert.match(during[0], /作成中.*閉じずに待ってください/);
  assert.equal(during[1], 'backup-status');
  assert.match(byId('backup-status').textContent, /控えができました/);
  assert.match(byId('backup-made').textContent, /2027.*案件の控え-20270102-030405.*3\.0 MB/);
  assert.equal(dom.window.document.activeElement, byId('backup-status'));

  reply = preview;
  await press('backup-choose');
  assert.ok(byId('backup-result').hidden, '前の結果を新しい確認と並べない');
  reply = { cancelled: true };
  await press('backup-cancel');
  assert.match(byId('backup-status').textContent, /取り消しました/);

  reply = preview;
  await press('backup-choose');
  byId('backup-folder').value = 'D:\\別';
  byId('backup-folder').oninput();
  assert.ok(byId('backup-check').hidden, '場所を変えたら確認し直す');

  // 壊れた版で失敗したら、その場で1件ずつ直せる。失敗の理由も消さない。
  const row = (no, plan, uses = []) => ({ position: no, no: String(no), title: '<img>', digest: 'd', odd: false, projectName: 'A', plan, uses });
  broken = [
    { ...row(1, 'erase', [{ name: '設計書の確認', sure: true }]), previous: true },
    row(2, 'restore'),
    { ...row(0, 'renumber'), odd: true, to: 3 },
  ];
  const box = dom.window.document.querySelector('.broken-versions');
  assert.ok(box.hidden);
  reply = preview;
  await press('backup-choose');
  reply = { status: 409, error: '第1版の本文を正しく読めません。' };
  await press('backup-create');
  assert.match(byId('backup-status').textContent, /第1版/);
  assert.equal(box.hidden, false);
  assert.match(box.textContent, /壊れた過去の版\s3件.*案件「A」の資料「<img>」\s第1版設計書の確認に使った版/);
  assert.match(box.textContent, /番号を読めない版前後の版の並びから、元の番号は第3版です/);
  assert.equal(box.querySelector('img'), null);
  const asked = [];
  globalThis.confirm = (text) => (asked.push(text), false);
  t.after(() => delete globalThis.confirm);
  const fix = async (n) => {
    box.querySelectorAll('button')[n].click();
    for (let i = 0; i < 20 && byId('backup-choose').disabled; i++)
      await new Promise((resolve) => setImmediate(resolve));
  };
  const count = sent.length;
  await fix(0);
  assert.match(asked[0], /第1版：本文を消す\n設計書の確認に使った版.*直前の版と比べられなくなります.*元に戻せません/);
  assert.equal(sent.length, count, '取り消したら何も送らない');
  globalThis.confirm = () => true;
  reply = { plan: 'erase', rows: [row(2, 'restore')] };
  await fix(0);
  const { position, no, digest, plan, uses } = broken[0];
  assert.deepEqual(sent.at(-1), { action: 'mend', approved: true, position, no, digest, plan, uses, previous: true });
  assert.match(byId('backup-status').textContent, /本文を消しました.*残りは 1 件/);
  assert.equal(dom.window.document.activeElement, byId('backup-status'));
  reply = { plan: 'restore', rows: [] };
  await fix(0);
  assert.match(byId('backup-status').textContent, /なくなりました。もう一度、控えを作ってください/);
  assert.ok(box.hidden);

  assert.equal(size(10), '10 バイト');
  assert.equal(size(500 * 1024 ** 3), '500 GB');
  assert.match(secretNotes(secrets).join(), /見つかりませんでした/);
  const found = secretNotes({
    ...secrets,
    rows: [{ project: 'A', area: 'タスク', likely: 2, possible: 0 }],
  }).join();
  assert.match(found, /写しや以前の版.*元の記録を直しても.*残ります.*発行元で無効/);
  const partial = secretNotes({ rows: [], more: 0, unread: 2, complete: false }).join();
  assert.doesNotMatch(partial, /見つかりませんでした/);
  assert.match(partial, /途中まで.*Excel の添付 2 件/);
});

test('控えに入るもの・入らないもの・暗号化しないことを操作の前に示す', () => {
  const html = readFileSync(new URL('pages/settings/settings.html', root), 'utf8');
  const at = (text) => html.indexOf(text);
  for (const text of ['控えに入らないもの', 'CLI の計画・パッチ', 'API キー', '暗号化されません', '待たされます'])
    assert.ok(at(text) > 0 && at(text) < at('id="backup-choose"'), text);
  assert.ok(at('作成中は、ほかの画面の操作も待たされます') < at('id="backup-choose"'));
  const names = [...html.matchAll(/<button id="(?:choose-store|backup-choose)"[^>]*>([^<]+)/g)];
  assert.equal(names.length, 2);
  assert.notEqual(names[0][1], names[1][1]);
});

test('過去の版を自動で消す目安が、画面・文書・実装で同じ', () => {
  const { versions, bytes } = versionLimits;
  const limits = new RegExp('資料で' + versions + '版、または案件の合計で' + bytes / 1024 ** 2 + 'MB');
  for (const path of [
    'front/pages/settings/settings.html',
    'docs/features/versions.md',
    'docs/requirements/基本機能.md',
  ])
    assert.match(readFileSync(new URL('../' + path, root), 'utf8'), limits, path);
});
