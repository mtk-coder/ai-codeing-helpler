import assert from 'node:assert/strict';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { chromium } from 'playwright';
import { fixture, mockGitHub } from '../helpers/github.mjs';
import { reply } from '../helpers/ai-provider.mjs';
import { browserTest } from '../helpers/browser-test.mjs';
import { stopServer } from '../helpers/stop-server.mjs';
import { readProjects, updateProjects } from '../../app/storage/projects.mjs';
import { server } from '../../app/server/web.mjs';
import * as github from '../../app/integrations/github.mjs';
import { createId } from '../../app/core/trace.mjs';

const integrated =
  github.history && existsSync(new URL('../../app/server/branch-proposals.mjs', import.meta.url))
    ? browserTest
    : test.skip;

integrated('実HTTPでGitHub履歴・順序・担当・AI送信確認と切替中の破棄を検証', async (t) => {
  const c = fixture(t);
  const tasks = ['入力の検証', '保存処理', '結合テスト', '要確認：通知の条件'].map((title, i) => ({
    id: createId('TASK'),
    title,
    planId: 'P',
    specIds: [],
    status: 'pending',
    dependsOn: [],
    stepId: i === 1 ? 'STEP-b' : null,
  }));
  tasks[2].dependsOn = tasks.slice(0, 2).map((t) => t.id);
  updateProjects(c, (db) =>
    Object.assign(db.projects[0], {
      githubRepositoryId: 5,
      tasks,
      plans: [{ id: 'P', title: '申請フォーム', steps: [], specIds: [] }],
    }),
  );
  const mock = mockGitHub();
  const sha = 'a'.repeat(40),
    other = 'b'.repeat(40),
    parent = 'c'.repeat(40);
  let mode = 'ok',
    calls = 0;
  const proposals = tasks.map(({ id, dependsOn }, i) => ({
    taskId: id,
    dependsOn,
    order: i + 1,
    branchName: 'feat/change-' + i,
    reason: '検証結果を利用',
    unknowns: i === 3 ? ['仕様が未定'] : [],
    conflictTaskIds: i === 3 ? [tasks[1].id] : [],
  }));
  process.env.ACH_GITHUB_CLIENT_ID = 'synthetic';
  process.env.ANTHROPIC_API_KEY = 'synthetic';
  const http = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const { hostname, pathname, searchParams } = new URL(url);
    if (hostname === 'api.anthropic.com') {
      calls++;
      return mode === 'failed' ? new Response('', { status: 503 }) : reply({ proposals });
    }
    if (pathname === '/user/installations')
      return Response.json({
        installations: [
          { id: 8, permissions: { contents: mode === 'forbidden' ? 'none' : 'read' } },
        ],
      });
    if (pathname.endsWith('/branches'))
      return Response.json(
        mode === 'empty'
          ? []
          : [
              { name: 'develop', commit: { sha: other } },
              { name: 'main', commit: { sha } },
            ],
      );
    if (pathname.endsWith('/commits')) {
      if (mode === 'stale')
        for (const id of [null, 'PROJECT-1'])
          updateProjects(c, (db) => {
            db.activeProjectId = id;
          });
      return Response.json([
        {
          sha: searchParams.get('sha'),
          // 一部だけの取得では、分かれた位置が両方の範囲の外にある。
          parents: [
            {
              sha: mode === 'partial' && searchParams.get('sha') === sha ? 'd'.repeat(40) : parent,
            },
          ],
          commit: { message: '検証を追加\n\n本文', committer: { date: '2026-01-02T03:04:05Z' } },
        },
        ...(mode === 'partial' ? [] : [{ sha: parent, parents: [] }]),
      ]);
    }
    return mock.fetch(url, options);
  });
  let base;
  t.mock.method(console, 'log', (line) => {
    base = new URL(line.split('Dashboard: ')[1]);
  });
  const srv = server(c, 0);
  t.after(() => stopServer(srv));
  await once(srv, 'listening');
  const headers = {
    Origin: base.origin,
    Authorization: 'Bearer ' + base.hash.slice(1),
    'Content-Type': 'application/json',
  };
  const auth = async (body) =>
    (
      await http(new URL('/api/github', base), {
        headers,
        ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
      })
    ).json();
  const login = await auth({ action: 'login', version: (await auth()).version });
  await delay(1050);
  assert.equal((await auth({ action: 'poll', version: login.version })).login, 'sample');
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1340, height: 1000 } });
  page.setDefaultTimeout(15000);
  await page.route('**/api/ai-settings', (route) =>
    route.fulfill({ json: { state: 'offline', claudeConfigured: true } }),
  );
  await page.goto(base.origin + '/tasks' + base.hash);
  const area = page.locator('#branches');
  const click = (name) => area.getByRole('button', { name }).click();
  const wait = (text) => area.getByText(text, { exact: false }).first().waitFor();
  const load = async (status) => {
    mode = status;
    await page.locator('#branch-open').click();
    await page.locator('#branch-open:enabled').waitFor();
  };
  await load('ok');
  const rows = area.locator('.branch-tree .branch-row:visible');
  assert.deepEqual(await rows.allTextContents(), ['main', '└─develop']);
  const develop = area.getByRole('button', { name: 'develop', exact: true });
  await develop.click();
  assert.equal(await develop.getAttribute('aria-expanded'), 'true');
  const commits = area.locator('.branch-commits:visible li');
  assert.equal(await commits.count(), 1);
  assert.match(await commits.first().textContent(), /^bbbbbbb 検証を追加 2026\/01\/02/);
  await develop.click();
  const plan = area.getByText('仮ブランチの計画', { exact: true });
  await plan.click();
  const baseSelect = area.getByLabel('起点の実ブランチ');
  assert.equal(await baseSelect.inputValue(), 'main');
  await baseSelect.selectOption('develop');
  const cards = area.locator('article');
  assert.equal(await cards.count(), 4);
  await wait('合流 ←');
  assert.equal(await area.locator('.lane').first().locator('article').count(), 2);
  if (process.env.ACH_BRANCH_IMAGES) {
    await area.screenshot({ path: join(process.env.ACH_BRANCH_IMAGES, 'parallel-1340.png') });
  }
  await cards.first().locator('summary').click();
  await cards.first().getByLabel('仮ブランチ名').fill('feat/validate');
  await cards.first().getByLabel('担当').selectOption('AI Bot');
  await cards.first().getByLabel(/順序/).fill('2');
  await click('計画を保存');
  await wait('ローカルに保存');
  await load('ok');
  assert.equal(await baseSelect.inputValue(), 'develop');
  await wait('feat/validate');
  await wait('予定 2 ・ AI Bot');
  for (const width of [1340, 360]) {
    await page.setViewportSize({ width, height: 1000 });
    assert.equal(
      await page.evaluate(
        () => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth,
      ),
      true,
    );
    if (process.env.ACH_BRANCH_IMAGES)
      await area.screenshot({
        path: join(process.env.ACH_BRANCH_IMAGES, 'branches-' + width + '.png'),
      });
  }
  await area.getByText('AI に依存', { exact: false }).click();
  const stored = readProjects(c).projects[0].branchPlans;
  const first = cards.first();
  await first.locator('summary').click();
  await first.getByLabel('担当').selectOption('人');
  const oversized = () =>
    page.route(
      '**/api/tasks/branch-proposals',
      (route) =>
        route.continue({
          postData: route.request().postData() + ' '.repeat(4096),
        }),
      { times: 1 },
    );
  await oversized();
  await click('送信内容を確認');
  await wait('4096 バイト');
  await click('送信内容を確認');
  await wait('api.anthropic.com');
  await oversized();
  await click('承認して送信');
  await wait('4096 バイト');
  await click('送信内容を確認');
  await wait('api.anthropic.com');
  const expired = Date.now() + 301000;
  const clock = t.mock.method(Date, 'now', () => expired);
  await click('承認して送信');
  await wait('やり直してください');
  clock.mock.restore();
  assert.equal(await area.locator('pre').count(), 0);
  assert.equal(await first.getByLabel('担当').inputValue(), '人');
  assert.deepEqual(readProjects(c).projects[0].branchPlans, stored);
  await click('送信内容を確認');
  await wait('api.anthropic.com');
  assert.equal(calls, 0);
  await click('承認して送信');
  await wait('AI の提案 ・');
  assert.equal(calls, 1);
  await click('提案を編集欄に反映');
  await wait('配置を確認しました');
  await wait('予定 2 ・ AI Bot');
  await wait('feat/validate');
  await wait('競合の可能性');
  await click('計画を保存');
  await wait('ローカルに保存');
  mode = 'failed';
  await click('送信内容を確認');
  await click('承認して送信');
  await wait('AI提案を取得できません');
  assert.equal(calls, 2);
  assert.equal(await area.locator('pre').count(), 0);
  const before = readProjects(c).projects[0].branchPlans;
  updateProjects(c, (db) => {
    db.projects[0].githubLinkVersion = 'relinked';
  });
  await click('計画を保存');
  await wait('変わりました');
  assert.deepEqual(readProjects(c).projects[0].branchPlans, before);
  await load('partial');
  await wait('一部のみ取得');
  // 親が取得範囲にないときは、既定ブランチの子として描かない。
  assert.deepEqual(await rows.allTextContents(), ['main', 'develop']);
  await load('empty');
  await wait('実ブランチがありません');
  await load('forbidden');
  await wait('読み取り権限');
  await load('stale');
  await wait('接続または案件が変わりました');
  assert.equal(await cards.count(), 0);
});
