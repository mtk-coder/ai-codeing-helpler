import { browserTest as test } from '../helpers/browser-test.mjs';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { reply } from '../helpers/ai-provider.mjs';
import { code, conflictProject, conflicted, request, resolved, spec } from '../helpers/conflicts.mjs';
import { stopServer } from '../helpers/stop-server.mjs';
import { server } from '../../app/server/web.mjs';
import { settings } from '../../app/services/review/tools.mjs';
import { readProjects, updateProjects } from '../../app/storage/projects.mjs';

const axe = readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');
// 画面の画像は、置き場所を指定したときだけ合成の案件から作る。
const shots = process.env.CONFLICT_SHOTS;

const desktop = { width: 1280, height: 900 };
async function workspace(t, viewport = desktop, answer = conflicted, text = request) {
  const { c, file, compare } = await conflictProject(t);
  await compare(answer, text);
  const provider = { answer: () => reply(resolved) };
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (_, options) => {
    calls.push(JSON.parse(options.body));
    return provider.answer();
  });
  let base;
  t.mock.method(console, 'log', (line) => {
    if (String(line).startsWith('Dashboard: ')) base = new URL(line.slice(11));
  });
  const srv = server(c, 0);
  t.after(() => stopServer(srv));
  await once(srv, 'listening');
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
  t.after(() => browser.close());
  const context = await browser.newContext({ viewport });
  const problems = [];
  const page = await context.newPage();
  page.setDefaultTimeout(30000);
  page.on('pageerror', () => problems.push('例外'));
  page.on('console', (msg) => {
    if (/Content Security Policy/.test(msg.text())) problems.push('CSP');
  });
  page.on('request', (req) => {
    if (new URL(req.url()).origin !== base.origin) problems.push('外部通信');
  });
  const open = async (path) => {
    await page.goto(base.origin + path + base.hash);
    await page.locator('#conflicts article').first().waitFor();
  };
  const project = () => readProjects(c).projects[0];
  const shot = async (name) => {
    if (shots) await page.screenshot({ path: join(shots, name + '.png'), fullPage: true });
  };
  return { c, file, page, open, project, calls, provider, problems, shot };
}
const chat = '/implementation-chat?projectId=PROJECT-a&taskId=TASK-a';
const cards = (page) => page.locator('#conflicts .conflict-list article');
const named = (scope, name) => scope.getByRole('button', { name, exact: true });
const checkAxe = async (page) => {
  await page.evaluate(axe);
  const found = await page.evaluate(async () =>
    (await globalThis.axe.run('#conflicts')).violations.map((v) => v.id),
  );
  assert.deepEqual(found, []);
};
const wide = (page) =>
  page.locator('html').evaluate((node) => node.scrollWidth - node.clientWidth);

test('詳細から直し方を選び、AI の案を一部だけ承認して、再照合で矛盾が消えたことを示す', async (t) => {
  const { page, open, project, calls, provider, problems, shot } = await workspace(t);
  await open(chat);
  const panel = page.locator('#conflicts');
  const [first, second, third] = [0, 1, 2].map((i) => cards(page).nth(i));
  await first.getByText('10個以上の注文は10%引きにする。').first().waitFor();
  assert.match(await first.innerText(), /見出し「割引」\s4行目/);
  assert.match(await first.innerText(), /指示と仕様書で割引率の条件が違うため/);
  // 箇所が不明なことは、詳細を閉じたままでも見える。
  await third.getByText('食い違う箇所の両方は特定できません', { exact: false }).waitFor();
  await shot('1-詳細と直し方');
  await first.getByRole('radio', { name: 'チャットの指示を直す' }).check();
  await first.getByLabel('補足・条件（任意）').fill('仕様書に合わせる');
  await second.locator('summary').click();
  await second.getByRole('radio', { name: '自分で直し方を書く' }).check();
  await second.getByLabel('直し方（必須）').fill('仕様書を正とする');
  // 画面を移っても、途中の選択と入力は残る。
  await open('/review?view=impact');
  await open(chat);
  assert.equal(await first.getByLabel('補足・条件（任意）').inputValue(), '仕様書に合わせる');
  assert.ok(await second.getByRole('radio', { name: '自分で直し方を書く' }).isChecked());
  await panel.getByText('2件を選択中').waitFor();

  // 失敗しても入力は残り、自動で送り直さない。
  provider.answer = () => new Response('', { status: 529 });
  await named(panel, 'AI に修正案を作らせる').click();
  await named(panel, '承認して送信').waitFor();
  assert.equal(calls.length, 0);
  await shot('2-送信前の確認');
  await named(panel, '承認して送信').click();
  await panel.getByText('接続先が混雑しています', { exact: false }).waitFor();
  assert.equal(calls.length, 1);
  assert.equal(await first.getByLabel('補足・条件（任意）').inputValue(), '仕様書に合わせる');

  const edit = (conflict, before, after) => ({
    conflicts: [conflict], target: 'T1', before, after, reason: '仕様書の条件に合わせるため',
  });
  provider.answer = () =>
    reply({ edits: [edit('F1', '20%引き', '10%引き'), edit('F2', '3,000円', '5,000円')], unresolved: [] });
  await named(panel, 'AI に修正案を作らせる').click();
  await named(panel, '承認して送信').click();
  const accept = named(panel, 'チェックした変更を反映');
  await accept.waitFor();
  assert.ok(await accept.isDisabled());
  assert.equal(project().conflictFixes[Object.keys(project().conflictFixes)[0]].request, undefined);
  await panel.getByRole('checkbox', { name: /^変更 1/ }).check();
  await panel.getByText('1件 / 2件を承認').waitFor();
  await shot('3-修正案の差分と承認');
  await checkAxe(page);
  await accept.dblclick();
  await panel.getByText('1件を反映しました', { exact: false }).waitFor();
  // 一覧を閉じても、残った修正案と矛盾が見出しで分かる。
  const fold = panel.locator('details.fold').filter({ hasText: '矛盾の詳細と直し方' }).first().locator(':scope > summary');
  assert.match(await fold.innerText(), /3件[\s\S]*矛盾が残っています・未反映の修正案 1件/);
  await panel.getByRole('checkbox', { name: /^変更 1/ }).waitFor();
  const fix = () => Object.values(project().conflictFixes)[0];
  assert.deepEqual([fix().applied.length, fix().proposal.edits.length], [1, 1]);
  await panel.getByRole('checkbox', { name: /^変更 1/ }).check();
  await accept.click();
  await accept.waitFor({ state: 'detached' });
  assert.equal(fix().applied.length, 2);
  await shot('4-反映後と再照合の案内');

  provider.answer = () => reply(resolved);
  // 接続していない送信先のままなら、送信せずに足りない項目を示す。
  await named(panel, '直した内容で再照合へ進む').click();
  await page.locator('#status').getByText('足りない項目を補ってから', { exact: false }).waitFor();
  await page.locator('#ai').selectOption('Claude');
  await named(panel, '直した内容で再照合へ進む').click();
  await page.locator('#send').waitFor();
  const sent = calls.length;
  assert.equal(await page.locator('#request').inputValue(), request.replace('20%', '10%').replace('3,000', '5,000'));
  await page.locator('#send').click();
  await page.locator('#comparison').getByText('意味照合　矛盾なし').waitFor();
  assert.equal(calls.length, sent + 1);
  // 反映していない矛盾は、指摘がなくても消えたと言わない。
  await panel.getByText('1件は解消を確認できません。').waitFor();
  await shot('5-再照合で解消');
  assert.deepEqual(problems, []);
});

test('Tool がオフでも、狭い画面とキーボードだけで仕様書を手入力で直せる', async (t) => {
  const { c, page, open, project, calls, problems, shot } = await workspace(t, { width: 360, height: 800 });
  updateProjects(c, (db) => settings(db, { ...settings(db), disabled: ['propose_conflict_fix'] }));
  await open('/review?view=impact&taskId=TASK-a');
  const panel = page.locator('#conflicts');
  await panel.getByText('propose_conflict_fix がオフ', { exact: false }).waitFor();
  assert.ok(await named(panel, 'AI に修正案を作らせる').isDisabled());
  const first = cards(page).first();
  const radio = first.getByRole('radio', { name: '仕様書「料金仕様書」を直す' });
  await radio.focus();
  await page.keyboard.press('Space');
  assert.ok(await radio.isChecked());
  const box = first.getByLabel('直した後の文　仕様書「料金仕様書」 4行目');
  await box.focus();
  await page.keyboard.press('Control+A');
  await page.keyboard.type('10個以上の注文は20%引きにする。');
  await named(panel, '入力した内容で修正案を作る').focus();
  await page.keyboard.press('Enter');
  const change = panel.getByRole('checkbox', { name: /^変更 1/ });
  await change.waitFor();
  assert.equal(project().documents[0].content, spec);
  await change.focus();
  await page.keyboard.press('Space');
  // 増えるタスクと影響するタスクを、承認の前に件数と名前で示す。
  await panel.getByText('反映すると、タスクが 1件増えます。').waitFor();
  await panel.getByText('要確認：10個以上の注文は20%引きにする。').waitFor();
  await panel.getByText('（いまのタスク）', { exact: false }).waitFor();
  await shot('6-狭い画面とToolオフ');
  assert.ok((await wide(page)) <= 0);
  await checkAxe(page);
  await named(panel, 'チェックした変更を反映').focus();
  await page.keyboard.press('Enter');
  await panel.getByText('1件を反映しました', { exact: false }).waitFor();
  assert.equal(project().documents[0].content, spec.replace('10%', '20%'));
  assert.equal(project().specRevisions['SPEC-a'].content, spec);
  // 反映で版が変わった矛盾は、再照合するまで古い箇所に反映しない。
  await panel.getByText('照合した後に変わった対象があります', { exact: false }).first().waitFor();
  assert.match(
    await panel.getByRole('link', { name: '実装チャットで再照合へ進む' }).getAttribute('href'),
    /^\/implementation-chat\?projectId=PROJECT-a&taskId=TASK-a&recheck=1#/,
  );
  assert.equal(calls.length, 0);
  assert.deepEqual(problems, []);
});

const impact = '/implementation-chat?step=impact&projectId=PROJECT-a&taskId=TASK-a';
const fixed = code.replace('0.8', '0.9');
// 矛盾を直した後の照合で選んだ候補から作る、模擬AIの差分。
function generated() {
  const refs = resolved.candidates[0].evidenceIds;
  const flow = { nodes: [{ id: 'a', label: '計算', changed: true }], edges: [] };
  const [head, before, tail] = code.split('\n');
  const after = fixed.split('\n')[1];
  return {
    candidateId: 'C1',
    patch: [
      'diff --git a/price.js b/price.js', '--- a/price.js', '+++ b/price.js', '@@ -1,3 +1,3 @@',
      ' ' + head, '-' + before, '+' + after, ' ' + tail, '',
    ].join('\n'),
    blocks: [{
      path: 'price.js', hunkIndex: 0, functionName: 'price', evidenceIds: refs,
      checks: refs.map(() => ({ ok: true, difference: '一致', fix: '不要' })),
      reason: '仕様に合わせる', impact: '金額', tests: ['確認'], beforeFlow: flow, afterFlow: flow,
    }],
  };
}
for (const [from, path] of [
  ['影響分析', impact],
  ['実装チャット', chat],
  ['差分確認・承認', '/review?view=impact&taskId=TASK-a'],
])
  test('「コードを直す」は、' + from + 'から始めても差分の承認まで止まらず進む', async (t) => {
    const s = await workspace(t, desktop, { ...conflicted, findings: [conflicted.findings[0]] });
    const { page, open, calls, provider, problems, shot, file } = s;
    const steps = [];
    const step = async (name, action) => {
      await action;
      steps.push(name);
    };
    await open(path);
    const panel = page.locator('#conflicts');
    await step('「コードを直す」を選ぶ', panel.getByRole('radio', { name: 'コードを直す' }).check());
    await step('修正案を作る', named(panel, '入力した内容で修正案を作る').click());
    await step('変更にチェックを入れる', panel.getByRole('checkbox', { name: /^変更 1/ }).check());
    await step('反映する', named(panel, 'チェックした変更を反映').click());
    await panel.getByText('コードがまだ変わっていません', { exact: false }).waitFor();
    if (from === '影響分析') await shot('7-影響分析から反映した後');
    if (from === '差分確認・承認')
      await step('再照合へ進む', panel.getByRole('link', { name: '実装チャットで再照合へ進む' }).click());
    else {
      await page.locator('#ai').selectOption('Claude');
      await step('再照合へ進む', named(panel, '直した内容で再照合へ進む').click());
    }
    if (from === '差分確認・承認') {
      // 送信先は画面を移った後に選ぶ。URL を開き直しても、確認を繰り返し開かない。
      await page.locator('#status').getByText('足りない項目を補ってから', { exact: false }).waitFor();
      assert.equal(new URL(page.url()).searchParams.has('recheck'), false);
      await page.locator('#ai').selectOption('Claude');
      await step('送信内容を確認する', page.locator('#preview').click());
    }
    const send = page.locator('#send');
    await send.waitFor();
    assert.equal(new URL(page.url()).searchParams.has('step'), false);
    assert.equal(calls.length, 0);
    if (from === '影響分析') await shot('8-影響分析から再照合の送信確認');
    await step('照合を送信する', send.click());
    const pick = page.getByRole('button', { name: /^差分生成を確認/ }).first();
    await pick.waitFor();
    await panel.getByText('前回の矛盾はすべて消えました。').waitFor();
    await panel.getByText('コードがまだ変わっていません', { exact: false }).waitFor();
    provider.answer = () => reply(generated());
    await step('候補の差分生成を確認する', pick.click());
    await step('差分生成を送信する', send.click());
    await step('この結果の承認へ進む', page.getByRole('button', { name: 'この結果の承認へ' }).first().click());
    const area = page.locator('#approval');
    const choice = area.locator('select').filter({ hasText: '割引率が10%であること' }).first();
    await step('観点を選ぶ', choice.selectOption({ label: '割引率が10%であること' }));
    await step('変更案に取り込む', area.getByRole('button', { name: 'この結果を変更案に取り込む' }).click());
    await step('ブロックにチェックを入れる', area.locator('input[type=checkbox]').first().check());
    assert.equal(readFileSync(file, 'utf8'), code);
    page.on('dialog', (dialog) => dialog.accept());
    await step('承認してコードへ反映する', area.getByRole('button', { name: '選択分を承認して反映' }).click());
    for (let i = 0; i < 100 && readFileSync(file, 'utf8') !== fixed; i++) await page.waitForTimeout(100);
    assert.equal(readFileSync(file, 'utf8'), fixed);
    assert.equal(calls.length, 2);
    assert.equal(steps.length, from === '差分確認・承認' ? 14 : 13);
    if (from === '影響分析') await shot('9-影響分析からコードの承認まで');
    t.diagnostic(from + '　' + steps.map((name, i) => i + 1 + '. ' + name).join('　') + '　外部送信 ' + calls.length + '回');
    assert.deepEqual(problems, []);
  });

test('別の窓から戻った後の入力も残り、規約の修正は再照合の後に差分を承認して元に戻せる', async (t) => {
  const answer = { ...conflicted, findings: [{ ...conflicted.findings[0], evidenceIds: ['E7'] }] };
  const s = await workspace(t, desktop, answer);
  const { page, open, project, provider, problems, shot } = s;
  await open(chat);
  const panel = page.locator('#conflicts');
  const first = cards(page).first();
  const note = first.getByLabel('補足・条件（任意）');
  const saved = () => Object.values(project().conflictFixes ?? {})[0]?.items.F1;
  const until = async (run) => {
    for (let i = 0; i < 100 && !run(); i++) await page.waitForTimeout(100);
    assert.ok(run());
  };
  await first.getByRole('radio', { name: 'チャットの指示を直す' }).check();
  await note.fill('最初の入力');
  await until(() => saved()?.note === '最初の入力');
  const back = page.waitForResponse((r) => r.url().includes('/api/conflicts?'));
  await page.evaluate(() => globalThis.dispatchEvent(new globalThis.Event('focus')));
  await back;
  await first.getByRole('radio', { name: /^規約/ }).check();
  await note.fill('続きの入力');
  await until(() => saved().note === '続きの入力' && saved().option === 'rule:RULE-a');

  await first.getByLabel(/^直した後の文/).fill('長くする');
  await named(panel, '入力した内容で修正案を作る').click();
  await panel.getByRole('checkbox', { name: /^変更 1/ }).check();
  await panel.getByText('影響するタスク', { exact: false }).first().waitFor();
  await named(panel, 'チェックした変更を反映').click();
  await panel.getByText('1件を反映しました', { exact: false }).waitFor();
  const text = () => project().aiRules.rules[0].text;
  assert.equal(text(), '長くする');

  // 同じ矛盾が別の根拠で返ったら、消えたと言わない。
  provider.answer = () => reply({ ...answer, findings: [{ ...answer.findings[0], evidenceIds: ['E5'] }] });
  await page.locator('#ai').selectOption('Claude');
  await named(panel, '直した内容で再照合へ進む').click();
  await page.locator('#send').click();
  await panel.getByText('1件は解消を確認できません。').waitFor();
  assert.equal(await panel.getByText('すべて消えました', { exact: false }).count(), 0);
  await shot('10-解消を確認できないとき');

  await panel.locator('.conflict-history summary').first().click();
  await panel.getByRole('button', { name: /^元に戻す/ }).click();
  const area = panel.getByRole('group', { name: '元に戻す前の確認' });
  await area.getByText('短くする').waitFor();
  await named(area, 'チェックした修正を元に戻す').waitFor();
  assert.ok(await named(area, 'チェックした修正を元に戻す').isDisabled());
  assert.equal(text(), '長くする');
  await area.getByRole('checkbox').check();
  await shot('11-規約を元に戻す確認');
  await checkAxe(page);
  await named(area, 'チェックした修正を元に戻す').click();
  await panel.getByText('1件の修正を元に戻しました。', { exact: false }).waitFor();
  assert.equal(text(), '短くする');
  assert.deepEqual(problems, []);
});

test('修正の後に空行を消して続けて直しても、元に戻す操作は行をつなげず、戻せない修正は前後の文を示す', async (t) => {
  const answer = { ...conflicted, findings: [{ ...conflicted.findings[0], quotes: [] }] };
  const original = '# 割引\n\n- 20%引き\n- 端数切捨\n\n送料は3,000円以上で無料にします。';
  const s = await workspace(t, desktop, answer, original);
  const { page, open, project, provider, problems, shot } = s;
  provider.answer = () => reply(answer);
  await open(chat);
  const panel = page.locator('#conflicts');
  const now = () => Object.values(project().conflictFixes).at(-1).request;
  async function fix(text) {
    const first = cards(page).first();
    await first.getByRole('radio', { name: 'チャットの指示を直す' }).check();
    await first.getByLabel(/^直した後の文/).fill(text);
    await named(panel, '入力した内容で修正案を作る').click();
    await panel.getByRole('checkbox', { name: /^変更 1/ }).check();
    await named(panel, 'チェックした変更を反映').click();
    await panel.getByText('1件の修正を反映しました', { exact: false }).waitFor();
    assert.equal(now(), text);
  }
  await panel.getByText('一度に反映できる変更は20か所まで', { exact: false }).waitFor();
  await fix(original.replace('- 20%引き\n', ''));
  await page.locator('#ai').selectOption('Claude');
  await named(panel, '直した内容で再照合へ進む').click();
  await page.locator('#send').waitFor();
  // 別に空行を1つ消してから照合し、近くをもう一度直す。
  const outside = '# 割引\n- 端数切捨\n\n送料は3,000円以上で無料にします。';
  await page.locator('#request').fill(outside);
  await page.locator('#preview').click();
  await page.locator('#send').click();
  await panel.getByText('1件の修正を反映しました', { exact: false }).waitFor({ state: 'detached' });
  assert.equal(project().aiResults.at(-1).request, outside);
  await fix(outside.replace('- 端数切捨\n', ''));

  const fold = panel.locator('.conflict-history details').first();
  const area = panel.getByRole('group', { name: '元に戻す前の確認' });
  const backs = panel.getByRole('button', { name: /^元に戻す\s/ });
  const openFold = async () => {
    if (!(await fold.evaluate((node) => node.open))) await fold.locator('summary').first().click();
  };
  // 先の修正は戻せない。後の修正は、反映した直前の文に完全に戻る。
  await openFold();
  await backs.nth(1).click();
  await area.getByText('別の変更が入っています', { exact: false }).waitFor();
  await backs.nth(0).click();
  await area.getByRole('checkbox').check();
  await named(area, 'チェックした修正を元に戻す').click();
  await panel.getByText('1件の修正を元に戻しました。', { exact: false }).waitFor();
  assert.equal(now(), outside);

  await openFold();
  assert.equal(await backs.count(), 1);
  await backs.first().click();
  await area.getByText('自動では戻しません', { exact: false }).waitFor();
  assert.equal(await area.getByRole('checkbox').count(), 0);
  const shown = await area.innerText();
  assert.match(shown, /変更前[\s\S]*- 20%引き[\s\S]*反映後[\s\S]*実装チャットの入力欄で直せます/);
  await shot('12-自動で戻せないとき');
  await checkAxe(page);
  await page.setViewportSize({ width: 360, height: 800 });
  assert.ok((await wide(page)) <= 0);
  await named(area, '取り消す').press('Enter');
  assert.ok(await area.isHidden());
  assert.equal(now(), outside);
  assert.deepEqual(problems, []);
});
