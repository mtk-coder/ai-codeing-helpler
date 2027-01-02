import { browserTest as test } from '../helpers/browser-test.mjs';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { reviewWorkspace, reviewPage } from '../helpers/review-browser.mjs';
import { materialsDigest } from '../../app/core/version.mjs';
import { readProjects, updateProjects } from '../../app/storage/projects.mjs';
import { transaction } from '../../app/storage/sqlite.mjs';
import { listVersions } from '../../app/storage/versions.mjs';

const axe = readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');

async function open(t, width) {
  const { repo, aux, registry, launch } = reviewWorkspace(t);
  const { url, request } = await launch();
  const post = async (path, data) => {
    const response = await request('/api/' + path, data);
    assert.equal(response.status, 200);
    return response.json();
  };
  const { activeProjectId: projectId } = await post('projects', {
    action: 'create',
    directory: repo,
    name: '合成案件',
  });
  const save = (body) => post('design', { projectId, ...body });
  const create = (type, title, content, rest = {}) =>
    save({ action: 'create', type, title, content, ...rest });
  const checks = async () =>
    (await (await request('/api/design?projectId=' + projectId)).json()).designChecks;
  const baseline = async (ids) => {
    const { materials } = await (await request('/api/baselines?projectId=' + projectId)).json();
    const { revision } = materials;
    return post('baselines', { projectId, action: 'create', title: '合意', revision, ids });
  };
  const page = await reviewPage(t, { viewport: { width, height: 800 }, bypassCSP: true });
  page.setDefaultTimeout(10000);
  const problems = [];
  page.on('pageerror', () => problems.push('例外'));
  page.on('console', (message) => {
    // 失敗の表示を確かめる場面の409は、ブラウザーが通信の失敗として記録する。
    if (message.type() === 'error' && !/status of 409/.test(message.text())) problems.push('記録');
  });
  const go = (path) => page.goto(url.origin + path + url.hash);
  // 焦点のある結果が、スクロールしなくても見え、横にはみ出さない。
  const visible = async () => {
    const shown = await page.evaluate(() => {
      const box = globalThis.document.activeElement.getBoundingClientRect();
      const { scrollWidth, clientWidth } = globalThis.document.documentElement;
      return box.height > 0 && box.top >= 0 && box.top < 780 && scrollWidth <= clientWidth;
    });
    assert.ok(shown);
  };
  const shot = (name) =>
    process.env.VERSIONS_SHOTS &&
    page.screenshot({ path: join(process.env.VERSIONS_SHOTS, name + '-' + width + '.png') });
  const audit = async (selector) => {
    await page.addScriptTag({ content: axe });
    const found = await page.evaluate(
      async (target) => (await globalThis.axe.run(target)).violations.length,
      selector,
    );
    assert.equal(found, 0);
  };
  return {
    ...{ aux, registry, projectId, save, create, checks, baseline, page, go, visible, shot, audit },
    clean: () => assert.equal(problems.length, 0),
    sql: (text) => transaction(registry, (db) => db.exec(text), true),
  };
}

for (const width of [1280, 360]) {
  test('幅' + width + 'で確認した版からの変更を見て、古い版の本文をキーボードで消す', async (t) => {
    const { create, save, checks, registry, page, go, visible, shot, audit, clean } = await open(
      t,
      width,
    );
    const first = Array.from({ length: 250 }, (_, i) => '旧い条件' + i).join('\n');
    const spec = await create('SPEC', '受付の仕様', first);
    const { specs: specVersions } = await checks();
    const design = await create('DESIGN', '受付画面', '氏名欄', {
      sourceIds: [spec.id],
      specVersions,
    });
    await save({ action: 'update', id: spec.id, content: '途中の条件' });
    await save({ action: 'update', id: spec.id, content: '氏名は必須\n電話は任意' });

    // 確認の後に2回変えても、確認した版から今までの変更をすべて見られる。
    await go('/design?view=documents&document=' + design.id);
    const check = page.locator('#design-check');
    await check.getByText(/第1版の仕様書で確認しました/).waitFor();
    await shot('check');
    await check.getByRole('button', { name: '変更内容を見る' }).press('Enter');
    const impact = page.locator('#spec-change');
    await impact.getByText('新 2行　電話は任意').waitFor();
    assert.equal(await impact.locator('.revision-lines [data-side="旧"]').count(), 250);
    assert.match(
      await impact.locator('select').first().locator('option:checked').textContent(),
      /第1版.*設計書を確認した版/,
    );
    // 行はすべて見えても、対象を探したのは先頭の行だけだと分かる。
    await impact.getByText(/先頭200行.*だけを調べたため、漏れ/).waitFor();
    await shot('impact');
    await audit('#spec-change');

    const past = page.locator('#versions');
    await past.locator('summary', { hasText: '過去の版' }).press('Enter');
    assert.match(await past.locator('summary').first().innerText(), /3版/);
    await past.getByRole('button', { name: '第2版の現在との差を見る' }).press('Enter');
    await past.getByText('旧 1行　途中の条件').waitFor();
    await visible();
    await shot('compare');
    const latest = past.getByRole('button', { name: '第3版の本文を見る' });
    await latest.press('Enter');
    await past.getByText('現在の本文と同じ内容です。').waitFor();
    assert.ok(await latest.evaluate((node) => node === globalThis.document.activeElement));
    await latest.press('Enter');
    await past.getByRole('button', { name: '第1版の本文を消す' }).press('Enter');
    await past.getByText('設計書の確認に使った版です。消すと').waitFor();
    await past.getByText(/矛盾の修正、AI との照合の記録/).waitFor();
    await visible();
    await shot('question');
    await audit('#versions');
    await past.getByRole('button', { name: '本文を消す', exact: true }).press('Enter');
    await past.getByText('第1版の本文を消しました。').waitFor();
    await visible();
    await shot('erased');
    assert.equal(await past.getByRole('button', { name: '第3版の本文を消す' }).count(), 0);
    assert.equal(JSON.stringify(readProjects(registry)).includes('旧い条件249\\n'), false);

    // 確認した版の本文がなければ、差に出ない変更があることを知らせる。
    await go('/design?view=documents&document=' + design.id);
    await check.getByText('確認した版の本文は残っていません').waitFor();
    clean();
  });

  test('幅' + width + 'で壊れた版を見つけ、直して控えを作る', async (t) => {
    const { aux, create, save, sql, page, go, visible, shot, clean } = await open(t, width);
    const doc = await create('DESIGN', '受付画面', '一');
    for (const content of ['二', '三']) await save({ action: 'update', id: doc.id, content });
    sql("UPDATE versions SET body='壊れた' WHERE no<3");
    await go('/design?view=documents&document=' + doc.id);
    const past = page.locator('#versions');
    await past.getByText('壊れた版 2件').waitFor();
    await past.locator('summary', { hasText: '過去の版' }).press('Enter');
    await shot('broken');
    await past.getByRole('button', { name: '第1版の本文を消す' }).press('Enter');
    await past.getByRole('button', { name: '本文を消す', exact: true }).press('Enter');
    await past.getByText('第1版の本文を消しました。').waitFor();
    await visible();

    const folder = join(aux, '控え置き場');
    mkdirSync(folder);
    await go('/settings?view=storage');
    await page.locator('#backup-folder:enabled').fill(folder);
    const make = async () => {
      await page.locator('#backup-choose').press('Enter');
      await page.locator('#backup-create:visible').press('Enter');
    };
    await make();
    const broken = page.locator('.broken-versions');
    await broken.getByText('壊れた過去の版　1件').waitFor();
    await visible();
    await shot('backup-broken');
    page.once('dialog', (dialog) => dialog.accept());
    await broken.getByRole('button', { name: /第2版：本文を消す/ }).press('Enter');
    await page.locator('#backup-status', { hasText: '壊れた過去の版はなくなりました' }).waitFor();
    await visible();
    await make();
    await page.locator('#backup-status', { hasText: '控えができました' }).waitFor();
    assert.equal(readdirSync(folder).length, 1);
    clean();
  });
}

test('UMLの図でも過去の版を開いて見られ、削除の前に版も消えることを示す', async (t) => {
  const { page, go, clean } = await open(t, 1280);
  await go('/uml?view=class');
  const form = page.locator('#uml-panel-class form').first();
  const message = form.locator(':scope > [role=status]');
  for (const name of ['甲', '乙']) {
    await form.locator('textarea').fill('classDiagram\n  class ' + name);
    await form.getByRole('button', { name: '保存', exact: true }).click();
    await message.filter({ hasText: '保存しました。' }).waitFor();
  }
  await form.locator('.versions > summary').click();
  await form.getByRole('button', { name: '第1版の現在との差を見る' }).click();
  await form.getByText('旧 2行　  class 甲').waitFor();
  let asked;
  page.once('dialog', (dialog) => {
    asked = dialog.message();
    return dialog.dismiss();
  });
  await form.getByRole('button', { name: '図を削除' }).click();
  assert.match(asked, /過去の版も消え、元に戻せません。基準の版に使った版は残ります。基準の版の記録を読めないときは、過去の版をすべて残します/);
  clean();
});

test('資料の削除は、変更案の確認と工程の判定だけが使う版を消し、確認文のとおり基準の版が使う版は残す', async (t) => {
  const { page, go, clean, create, save, baseline, registry, projectId } = await open(t, 1280);
  const spec = await create('SPEC', '受付の仕様', '氏名は必須');
  const design = await create('DESIGN', '受付画面', '秘密の値', { sourceIds: [spec.id] });
  const rows = () => transaction(registry, (sql) => listVersions(sql, projectId, design.id));
  await save({ action: 'update', id: design.id, content: '判定した本文' });
  await save({ action: 'update', id: design.id, content: '合意した本文' });
  await baseline([design.id]);
  const noted = (no) => {
    const materials = { [design.id]: rows()[no - 1].digest };
    return { materials, materialsDigest: materialsDigest(materials) };
  };
  const target = { purpose: 'review', targetId: 'CHANGE-a', items: [] };
  const run = { id: 'INSPECTION-a', ...target, ...noted(1) };
  const decision = { id: 'GATE-a', phase: 'design', result: 'done', reason: '', ...noted(2) };
  updateProjects(registry, (db) => {
    const [project] = db.projects;
    project.inspections = [run];
    project.phaseDecisions = [decision];
  });
  await save({ action: 'update', id: design.id, content: '直した本文' });
  await go('/design?view=documents&document=' + design.id);
  const past = page.locator('#versions');
  await past.locator('summary', { hasText: '過去の版' }).press('Enter');
  for (const name of ['変更案の確認', '工程の判定', '基準の版'])
    await past.getByText(new RegExp(name)).first().waitFor();
  assert.equal(rows().length, 4);
  let asked;
  page.once('dialog', (dialog) => {
    asked = dialog.message();
    return dialog.accept();
  });
  await page.locator('#remove').click();
  await page.waitForFunction(
    (id) => !globalThis.document.querySelector('#documents, main')?.textContent.includes(id),
    design.id,
  );
  assert.match(asked, /過去の版も消え、元に戻せません。基準の版に使った版は残ります/);
  assert.deepEqual(
    rows().map((row) => row.no),
    [3],
  );
  const [project] = readProjects(registry).projects;
  assert.deepEqual([project.inspections, project.phaseDecisions], [[run], [decision]]);
  clean();
});
