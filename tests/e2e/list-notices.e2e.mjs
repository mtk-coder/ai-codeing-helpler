import assert from 'node:assert/strict';
import { browserTest as test } from '../helpers/browser-test.mjs';
import { allLists } from '../helpers/all-lists.mjs';
import { git, patch, run } from '../helpers/review.mjs';
import { reviewPage } from '../helpers/review-browser.mjs';
import { updateProjects } from '../../app/storage/projects.mjs';

// 一覧を閉じたまま画面を開き、注意が見出しに残ることと、頼んだ結果が開いて示されることを確かめる。
async function opened(t) {
  const lists = await allLists(t);
  const page = await reviewPage(t, { viewport: { width: 1280, height: 900 } });
  page.setDefaultTimeout(10000);
  const at = (id) => page.locator('#' + id);
  return {
    ...lists,
    page,
    at,
    change: (edit) => updateProjects(lists.registry, (db) => edit(db.projects[0])),
    async open(path, ...names) {
      await page.goto(lists.url.origin + path + lists.url.hash);
      await page.evaluate(
        (closed) =>
          globalThis.sessionStorage.setItem(
            'ach-folds',
            JSON.stringify(Object.fromEntries(closed.map((name) => [name, false]))),
          ),
        names,
      );
      await page.reload();
      await page.locator('#app-nav[data-project-state=ready]').waitFor();
      await page.waitForLoadState('networkidle');
    },
    // 見えていても、閉じていなければ確かめたことにならない。
    async note(fold, text) {
      await fold.locator(':scope > summary .fold-note:visible').getByText(text).waitFor();
      assert.equal(await fold.evaluate((el) => el.open), false);
    },
    async closed(fold) {
      await fold.waitFor({ state: 'attached' });
      assert.equal(await fold.evaluate((el) => el.open), false);
    },
    shown: (fold) => fold.and(page.locator('[open]')).waitFor({ state: 'attached' }),
    // 利用者が閉じた記録は、自動で開いても変えない。
    async kept(...names) {
      const saved = await page.evaluate(() => globalThis.sessionStorage.getItem('ach-folds'));
      for (const name of names) assert.equal(JSON.parse(saved)[name], false);
    },
  };
}

const findings = [
  {
    kind: 'missing',
    location: '1行目',
    reason: '範囲の不足',
    example: '範囲を書く',
    before: '整数範囲',
    after: '入力の範囲',
  },
];

test('閉じた一覧の見出しに、確認や対応が必要なことを残す', async (t) => {
  const { open, page, at, note, change, repo, aux } = await opened(t);
  git(repo, 'checkout', 'HEAD', '--', 'second.txt');
  run(repo, 'propose', 'prepare', patch(aux, repo, 'one\n', 'two\n', 'step.diff', 'second.txt'));
  change((project) => {
    project.impacts['TASK-1'].root = project.directory + '-old';
    const [result] = project.aiResults;
    project.aiResults.push({ ...result, resultId: 'RESULT-2', status: 'failed', text: '' });
    project.aiResults.push({
      ...result,
      resultId: 'RESULT-3',
      instructionId: 'INSTRUCTION-0',
      status: 'failed',
      text: '',
    });
    project.records.find((row) => row.id === 'CHANGE-0').digest = 'f'.repeat(64);
  });

  await open('/review?view=impact', 'review-impact');
  await at('task').selectOption('TASK-1');
  await note(at('impact-fold'), '承認先が異なります・再分析が必要');

  await open('/review?view=cli', 'review-flow');
  await note(at('flow-fold'), '承認待ち 1件');

  await open('/security?view=history', 'security-results');
  await note(at('results-fold'), '要再確認 1件・最新の検査で指摘の候補あり 1件');

  await open('/inspection?view=history', 'inspection-history');
  await at('purpose').selectOption('review');
  await note(at('history-fold'), /要再確認 1件・不適合あり 1件・未確認の項目あり 1件/);

  // 同じ対象をやり直して問題がなくなれば、過去の記録を残したまま見出しの注意は減る。
  change((project) => {
    const { inspections, security } = project;
    const checked = inspections.find((row) => row.targetId === 'CHANGE-1');
    inspections.push({
      ...checked,
      id: checked.id + '9',
      items: checked.items.map((item) => ({
        ...item,
        status: 'pass',
        location: '画面',
        reason: '表示あり',
      })),
    });
    const scanned = security.results.find((row) => row.changeId === 'CHANGE-1');
    security.results.push({ ...scanned, id: scanned.id + '9', findings: [] });
  });
  await open('/inspection?view=history', 'inspection-history');
  await at('purpose').selectOption('review');
  await at('history-count').getByText('3件').waitFor();
  assert.equal(await at('history-note').textContent(), '要再確認 1件');
  await open('/security?view=history', 'security-results');
  await at('results-count').getByText('3件').waitFor();
  assert.equal(
    await at('results-note').textContent(),
    '要再確認 1件',
  );

  // 入力とエラーは一覧の外に残り、未保存の有無は閉じた見出しでも分かる。
  await open('/uml?view=class', 'uml-class');
  const uml = at('uml-panel-class');
  await uml.locator('.uml-entry textarea').fill('壊れた図');
  await note(uml.locator('details.fold', { hasText: '図の一覧' }), '表示中 図 1・未保存 1件');
  await uml.locator('.diagram-status.failed').waitFor();
  assert.equal(await uml.locator('details .uml-entry, details .diagram-status').count(), 0);
  await uml.getByRole('button', { name: '＋ 図を追加' }).click();
  await note(uml.locator('details.fold', { hasText: '図の一覧' }), '表示中 図 2・未保存 1件');
  // 長い名前は省略し、見出しを高くしない。未保存の件数は省略しない。
  const long = '長い図の名前'.repeat(16);
  const head = uml.locator('details.fold', { hasText: '図の一覧' }).locator(':scope > summary');
  const title = uml.locator('.uml-entry:not([hidden]) input[type=text]').first();
  for (const width of [1280, 360, 320]) {
    await page.setViewportSize({ width, height: 900 });
    await title.fill(long);
    await head.getByText('表示中 ' + long).waitFor();
    assert.ok((await head.boundingBox()).height <= 100);
    assert.equal(await head.locator('.uml-current').getAttribute('title'), long);
    const unsaved = await head.getByText('未保存 2件').boundingBox();
    assert.ok(unsaved.x + unsaved.width <= width);
  }
  await page.setViewportSize({ width: 1280, height: 900 });
  page.once('dialog', (dialog) => dialog.accept());

  // 表示時に原本を読めなくても、閉じた欄は開かず、見出しで示す。
  await page.route(/\/api\/attachments\?/, (route) =>
    route.fulfill({ status: 409, json: { error: '原本を読めません。' } }),
  );
  await open('/projects?view=materials');
  for (const kind of ['spec', 'inspection', 'rule'])
    await note(page.locator('#setup [data-kind=' + kind + ']'), /原本を取得できません/);
  await page.unroute(/\/api\/attachments\?/);

  await open('/implementation-chat', 'chat-history');
  await note(at('history-fold'), '要確認 1件');

  await open('/inspection?view=tables', 'inspection-items');
  await at('add').click();
  await at('items-fold').locator(':scope > summary').click();
  await note(at('items-fold'), '未入力 1件');

  await open('/traceability', 'trace-table');
  await note(at('table-fold'), /不足あり \d+件/);

  await open('/tasks?view=list', 'tasks-checklists');
  await note(at('checklist-fold'), /要確認 \d+件/);

  await open('/ai-rules.html?view=history', 'ai-rules-history');
  await at('task').selectOption('TASK-1');
  await note(at('history-fold'), '成功以外の結果 2件');

  await open('/design?view=plans', 'design-steps');
  await at('add').click();
  await note(at('steps-fold'), '工程名が未入力 1件');

  await open('/testing?step=results', 'testing-cases');
  await note(at('cases-fold'), /失敗 1件|要再確認/);
  await at('cases-fold').locator(':scope > summary').click();
  const card = page.locator('.case', { hasText: '二重送信' });
  await card.locator(':scope > summary').click();
  await card.locator('.runs-fold > summary').click();
  await note(card.locator('.runs-fold'), '失敗 2件');

  // 追跡ファイルを取得できないことは、対象を選ぶ欄を閉じていても分かる。
  await page.route(/\?tracked$/, async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), paths: null } });
  });
  await open('/implementation-chat?step=impact', 'chat-impact-files');
  await note(page.locator('details.fold', { has: at('files') }), '一覧を取得できません');
  // 添付の欄は閉じて始まるため、外側の見出しにも残す。
  await open('/implementation-chat');
  await note(at('extras'), '追跡ファイルの一覧を取得できません');
});

test('別のファイルだけを検査しても、以前の指摘と要再確認を見出しに残す', async (t) => {
  const { open, page, at, note, change } = await opened(t);
  const earlier = (count) => '以前の検査に未確認の指摘か要再確認あり ' + count + '件';
  async function scan(changeId, files = { 'other.js': 'const a = 1;' }) {
    await open('/security?view=scan', 'security-results');
    await at('table').selectOption({ index: 1 });
    await at('target').selectOption(changeId);
    for (const [i, [path, code]] of Object.entries(files).entries()) {
      if (i) await at('add').click();
      await page.locator('#blocks .path').nth(i).fill(path);
      await page.locator('#blocks .line').nth(i).fill(path === 'log.js' ? '9' : '1');
      await page.locator('#blocks textarea').nth(i).fill(code);
    }
    await at('inspect').click();
    await page.getByText('検査しました。').waitFor();
    await open('/security?view=history', 'security-results');
  }
  await open('/security?view=history', 'security-results');
  await note(at('results-fold'), /^最新の検査で指摘の候補あり 2件$/);

  // 指摘を直さずに、別のファイルを検査する。
  await scan('CHANGE-1');
  await note(at('results-fold'), '最新の検査で指摘の候補あり 1件・' + earlier(1));
  await at('results-fold').locator(':scope > summary').click();
  await at('results')
    .getByText(/候補 2 件（解決は未確認）/)
    .first()
    .waitFor();
  assert.doesNotMatch(await at('results').textContent(), /再確認不要/);

  // 変更案の版が変わり、以前のファイルを検査し直さずに別のファイルを検査する。
  change((project) => {
    project.records.find((row) => row.id === 'CHANGE-0').specIds = [];
    project.security.results.find((row) => row.changeId === 'CHANGE-0').findings = [];
  });
  await open('/security?view=history', 'security-results');
  await note(at('results-fold'), '要再確認 1件・' + earlier(1));
  await scan('CHANGE-0');
  await note(at('results-fold'), new RegExp('^' + earlier(2) + '$'));

  // 工程完了チェックも同じ2件を残す。
  const gate = async () => {
    await open('/tasks?view=list');
    await at('check-phase').click();
    const row = page.locator('#phase-gate details', { hasText: 'セキュリティ' }).first();
    await row.waitFor();
    return row.locator(':scope > summary').innerText();
  };
  assert.match(await gate(), /失敗 1件、古い結果 1件、未確認 2件、確認済み 2件/);

  // 以前のファイルを検査し直すと、その結果だけが外れる。
  await scan('CHANGE-0', { 'app.js': 'const a = 1;', 'log.js': 'const b = 1;' });
  await note(at('results-fold'), new RegExp('^' + earlier(1) + '$'));
  // 検査では外せない指摘は、内容を見て確認済みにできる。
  await at('results-fold').locator(':scope > summary').click();
  const entry = page.locator('#results > details', { hasText: /候補 2 件（解決は未確認）/ });
  if (!(await entry.evaluate((el) => el.open))) await entry.locator(':scope > summary').click();
  await entry.getByRole('button', { name: '確認済みにする' }).click();
  await at('accept-confirm').click();
  await page.getByText('記録を確認済みにしました。').waitFor();
  assert.equal(await at('results-note').textContent(), '');
  await page.setViewportSize({ width: 320, height: 800 });
  assert.ok(
    await page.evaluate(
      () => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth,
    ),
  );
  assert.doesNotMatch(await gate(), /失敗|古い結果/);
});

test('頼んだ操作の結果と入力の不足は、閉じた一覧を開いて示す', async (t) => {
  const { open, page, at, closed, shown, kept } = await opened(t);

  await open('/review?view=impact', 'review-impact');
  await at('task').selectOption('TASK-1');
  await closed(at('impact-fold'));
  await at('targets').fill('note.txt');
  await at('analyze').click();
  await shown(at('impact-fold'));
  await kept('review-impact');

  await open('/review?view=git', 'review-diff');
  await closed(at('diff-fold'));
  await at('show-staged').click();
  await shown(at('diff-fold'));

  await open('/consistency', 'consistency-results');
  await at('extract').click();
  await at('compare').click();
  await shown(page.locator('details.fold', { hasText: '比較の結果' }));
  await kept('consistency-results');

  await open('/security?view=scan', 'security-results');
  await at('table').selectOption({ index: 1 });
  await at('target').selectOption('CHANGE-1');
  await closed(at('results-fold'));
  await page.locator('#blocks .path').fill('app.js');
  await page.locator('#blocks textarea').fill('updateUser();');
  await at('inspect').click();
  await shown(at('results-fold'));

  await open('/testing?step=test', 'testing-candidates');
  await closed(at('candidates-fold'));
  await at('preview').click();
  await shown(at('candidates-fold'));
  await kept('testing-candidates');

  await open('/ai-rules.html?view=compose', 'ai-rules-rules', 'ai-rules-targets');
  await at('task').selectOption('TASK-1');
  await at('ai').selectOption('Claude');
  await at('request').fill('空欄を拒否する');
  await at('allowed').fill('note.txt');
  const rules = page.locator('#rules input');
  await rules.first().waitFor({ state: 'attached' });
  await closed(at('rules-fold'));
  const create = page.locator('#compose button:not([type=button])').first();
  await create.click();
  await shown(at('rules-fold'));
  await rules.first().check();
  await create.click();
  await page.locator('#external:not([disabled])').waitFor();
  await closed(at('targets-fold'));
  await at('prepare').click();
  await shown(at('targets-fold'));

  await open('/inspection?view=tables', 'inspection-items');
  await closed(at('items-fold'));
  await at('attachments').getByRole('button', { name: 'プレビュー' }).first().click();
  page.once('dialog', (dialog) => dialog.accept());
  await at('attachments').getByRole('button', { name: '下書きに取り込む' }).click();
  await shown(at('items-fold'));

  await open('/design?view=plans', 'design-sources', 'design-steps');
  await at('add').click();
  await at('title').fill('新しい計画');
  const step = page.locator('#steps input').first();
  const save = at('save');
  const [sources, steps] = [at('choices-fold'), at('steps-fold')];
  // 必須の空欄はブラウザーが、空白だけの名前は保存前の確認が見つける。
  await save.click();
  await shown(steps);
  await step.fill(' ');
  await closed(sources);
  await save.click();
  await shown(sources);
  await page.locator('#choices input').first().check();
  await steps.locator(':scope > summary').click();
  await closed(steps);
  await save.click();
  await shown(steps);
  await steps.locator(':scope > summary').click();
  await page.getByRole('button', { name: /工程を追加/ }).click();
  await shown(steps);
});

test('応答を待つ間に閉じた欄も、結果とエラーが届いたら開いて示す', async (t) => {
  const { open, page, at, closed, shown, kept, change } = await opened(t);
  change((project) => {
    project.defaults = { draftCheck: true };
  });
  let answer;
  await page.route('**/api/draft-check', async (route) => {
    const body = route.request().postDataJSON();
    if (!body) return route.fallback();
    if (body.action === 'send') return route.fulfill(answer);
    await route.fulfill({
      json: { confirmation: 'abc', endpoint: 'mock', payload: { model: 'test' } },
    });
  });
  // 前の指摘を閉じたままでも、新しい指摘は開く。
  await open('/design?view=documents', 'draft-findings');
  await page.locator('#list button').first().click();
  const box = page.locator('.draft-check');
  const fold = box.locator('details.fold');
  answer = { json: { findings } };
  await box.getByText('送信内容を確認').click();
  await box.getByText('承認して送信').click();
  await shown(fold);
  await kept('draft-findings');
  // 反映本文案が空なら、閉じていても開いて入力欄へ移る。
  await box.getByRole('checkbox').check();
  await box.locator('textarea').fill('');
  await fold.locator(':scope > summary').click();
  await closed(fold);
  await box.getByText('選択した提案を反映').click();
  await shown(fold);

  // 添付は画面のほかの操作を止めないため、途中で外側の欄も閉じられる。
  const responses = [];
  await page.route(/\/api\/attachments\?.*action=upload/, async (route) => {
    const response = Promise.withResolvers();
    responses.push(response);
    await route.fulfill(await response.promise);
  });
  await open('/projects?view=materials', 'attachments-rule');
  const rule = page.locator('#setup [data-kind=rule]');
  const originals = rule.locator('details.fold', { hasText: '原本の一覧' });
  await rule.locator(':scope > summary').click();
  for (const [status, text] of [
    [409, '版が変わりました。'],
    [200, '原本を保存しました。'],
  ]) {
    await rule.locator('input[type=file]').setInputFiles({
      name: '追加.md',
      mimeType: 'text/markdown',
      buffer: Buffer.from('# 見出し'),
    });
    const sent = page.waitForRequest(/action=upload/);
    await rule.getByRole('button', { name: '原本を添付' }).click();
    await sent;
    await rule.locator(':scope > summary').click();
    await closed(rule);
    responses.at(-1).resolve({ status, json: status === 200 ? {} : { error: text } });
    await shown(rule);
    await rule.getByText(text).waitFor();
  }
  await shown(originals);
  await kept('attachments-rule', 'projects-setup-rule');

  // 候補の作成中に閉じても、作成できなかった理由を示す。
  const failed = Promise.withResolvers();
  await page.route('**/api/testing/generate_test_cases', async (route) => {
    await failed.promise;
    await route.fulfill({ status: 409, json: { error: '候補を作成できません。' } });
  });
  await open('/testing?step=test');
  await at('preview').click();
  await at('builder').locator(':scope > summary').click();
  await closed(at('builder'));
  failed.resolve();
  await shown(at('builder'));
  await at('proposal-status').getByText('候補を作成できません。').waitFor();

  // 下書きに反映できない提案は、閉じた欄を開いて理由を示す。
  answer = { json: { findings: [{ ...findings[0], before: '本文にない記述' }] } };
  await open('/projects?view=materials');
  const spec = page.locator('#setup [data-kind=spec]');
  await spec.locator(':scope > summary').click();
  await spec.locator('form input').first().fill('保存');
  await spec.locator('form textarea').first().fill('整数範囲を決める。');
  await spec.getByText('送信内容を確認').click();
  await spec.getByText('承認して送信').click();
  await spec.getByRole('checkbox', { name: /この提案を選択/ }).check();
  await spec.locator(':scope > summary').click();
  await closed(spec);
  await spec.getByText('選択した提案を反映').dispatchEvent('click');
  await shown(spec);
  await spec.getByText(/変更箇所を一意に特定できない/).waitFor();

  await open('/projects?view=manage');
  await at('advanced').locator(':scope > summary').click();
  await at('advanced').locator('textarea').fill('{');
  await at('advanced').locator(':scope > summary').click();
  await closed(at('advanced'));
  await page.locator('#editor button:not([type=button])').first().click();
  await shown(at('advanced'));
  page.once('dialog', (dialog) => dialog.accept());

  // 保存できない定義は、閉じた欄を開いて示す。
  await open('/settings?view=tools');
  const tests = page.locator('details', { has: at('tool-tests') });
  await tests.locator(':scope > summary').click();
  await at('tool-tests').fill('[');
  await tests.locator(':scope > summary').click();
  await closed(tests);
  await at('save-tools').click();
  await shown(tests);
});

test('送信した依頼と質問の結果は、閉じた会話履歴を開いて示す', async (t) => {
  const { open, page, at, closed, shown } = await opened(t);
  await page.route('**/api/ai-rules/instructions*', async (route) => {
    const body = route.request().method() === 'POST' && route.request().postDataJSON();
    if (body?.action !== 'send') return route.fallback();
    await route.fulfill({
      json: { resultId: 'RESULT-9', taskId: 'TASK-1', status: 'failed', references: [] },
    });
  });
  for (const mode of ['consult', 'implement']) {
    await open('/implementation-chat', 'chat-history');
    await at(mode).click();
    await at('ai').selectOption('Claude');
    await at('request').fill('見出しを短くする');
    if (mode === 'implement') {
      await page.locator('#targets input').first().check();
      await page.locator('#rules input').first().check();
    }
    await closed(at('history-fold'));
    await at('preview').click();
    // 相談は確認の操作でそのまま送り、実装依頼は全文を見てから送る。
    if (mode === 'implement') await at('send').click();
    await shown(at('history-fold'));
  }
});
