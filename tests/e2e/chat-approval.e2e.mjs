import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { chromium } from 'playwright';
import { setup, git, patch, launch } from '../helpers/review.mjs';
import { context } from '../../app/integrations/git.mjs';
import { readProjects, updateProjects } from '../../app/storage/projects.mjs';
import { snapshotTargets, instructionVersion } from '../../app/core/ai-results.mjs';

test('チャット部品から保存結果を取り込み先頭だけをステージし、復帰しても残りを保留する', async (t) => {
  const from = Array.from({ length: 24 }, (_, i) => i + '\n').join('');
  const { repo, aux, file } = setup(t, 'note.txt', from);
  const c = context(repo);
  const diff = readFileSync(
    patch(aux, repo, from, 'first\n' + from.replace('23\n', 'last\n')),
    'utf8',
  );
  const task = {
    id: 'TASK-1',
    title: '両端の編集',
    status: 'pending',
    stepId: null,
    planId: null,
    specIds: [],
    dependsOn: [],
  };
  const instruction = {
    id: 'INSTRUCTION-1',
    taskId: task.id,
    ai: 'Codex',
    instruction: '両端を変更',
    ruleIds: ['RULE-1'],
    templateId: 'TEMPLATE-1',
    policy: { allowedPaths: ['note.txt'], deniedPaths: [], maxFiles: 1, maxLines: 3 },
  };
  const projectId = 'PROJECT-1';
  updateProjects(c, (db) => {
    db.activeProjectId = projectId;
    db.projects.push({
      id: projectId,
      name: '試験',
      directory: c.root,
      tasks: [task],
      records: [task],
      links: [],
      checklists: [
        {
          id: 'CHECKLIST-1',
          title: '実装',
          purpose: 'implementation',
          items: [{ id: 'ITEM-1', text: '範囲' }],
        },
      ],
      aiRules: {
        instructions: [instruction],
        rules: [{ id: 'RULE-1', text: '規約' }],
        templates: [{ id: 'TEMPLATE-1', text: '雛形' }],
      },
    });
  });
  const { url, request } = await launch(t, repo);
  const impact = await request('/api/implementation/impact', {
    method: 'POST',
    headers: { Origin: url.origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ projectId, taskId: task.id, targets: [{ file: 'note.txt' }] }),
  });
  assert.equal(impact.status, 200);
  const ids = {
    projectId,
    taskId: task.id,
    instructionId: instruction.id,
    analysisId: (await impact.json()).id,
    resultId: 'RESULT-1',
  };
  updateProjects(c, (db) => {
    const project = db.projects[0];
    project.aiResults = [
      {
        ...ids,
        ai: instruction.ai,
        status: 'success',
        ...snapshotTargets(project, task.id, instruction.policy, ['note.txt']),
        instructionVersion: instructionVersion(project, instruction),
        text: JSON.stringify({
          patch: diff,
          blocks: [{ reason: '先頭の追加' }, { reason: '末尾の置換' }],
        }),
      },
    ];
  });
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
  t.after(() => browser.close());
  const page = await browser.newPage();
  // 親画面と静的配信を隔離。基盤導入前のみ、照合用の両 GET を合成する。
  const state = await (await request('/api/state')).json();
  const mockGit = !('gitRoot' in state);
  t.diagnostic(mockGit ? 'Git 照合 GET は模擬' : 'Git 照合 GET は実 API');
  await page.route('**/*', async (route) => {
    const request = route.request();
    const { origin, pathname } = new URL(request.url());
    if (origin !== url.origin) return route.abort();
    if (pathname === '/fixture')
      return route.fulfill({ contentType: 'text/html', body: '<main></main>' });
    if (pathname === '/shared/chat-approval.js' && process.env.CHAT_APPROVAL_STATIC !== 'live')
      return route.fulfill({
        contentType: 'text/javascript',
        body: readFileSync(new URL('../../front/shared/chat-approval.js', import.meta.url)),
      });
    if (mockGit && ['/api/state', '/api/projects'].includes(pathname))
      return route.fulfill({ json: { activeProjectId: projectId, gitRoot: c.root } });
    if (mockGit && pathname === '/api/implementation') {
      const response = await route.fetch();
      return route.fulfill({
        response,
        json: { ...(await response.json()), gitRoot: c.root, selectionRevision: 0 },
      });
    }
    return route.continue();
  });
  const open = async () => {
    await page.goto(url.origin + '/fixture');
    await page.evaluate(
      async ({ ids, token }) => {
        const { mountChatApproval } = await import('/shared/chat-approval.js');
        mountChatApproval(globalThis.document.querySelector('main'), {
          ...ids,
          api: async (path, { method, body, signal }) => {
            const response = await fetch(path, {
              method,
              signal,
              body: JSON.stringify(body),
              headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
            });
            if (!response.ok) throw new Error('API');
            return response.json();
          },
        });
      },
      { ids, token: url.hash.slice(1) },
    );
  };
  const head = git(repo, 'rev-parse', 'HEAD');
  function verify(content) {
    assert.equal(git(repo, 'rev-parse', 'HEAD'), head);
    assert.equal(git(repo, 'show', ':note.txt'), content);
    assert.equal(readFileSync(file, 'utf8'), content);
  }
  await open();
  await page.getByText('この結果を変更案に取り込む').click();
  const boxes = page.getByRole('checkbox');
  await boxes.nth(1).waitFor();
  assert.equal(await boxes.first().isChecked(), false);
  await boxes.first().check();
  verify(from);
  await page.getByText('選択分を承認', { exact: false }).click();
  await page.getByText(/適用済み/).waitFor();
  verify('first\n' + from);
  await open();
  await page.getByText('保留 1 ブロック中 0 件を選択').waitFor();
  assert.equal(await boxes.count(), 1);
  assert.equal(await boxes.first().isChecked(), false);
  assert.match(await page.locator('fieldset').innerText(), /末尾の置換/);
  const changes = readProjects(c).projects[0].records.filter((r) => r.resultId === ids.resultId);
  assert.equal(changes.length, 1);
  assert.equal(changes[0].approvals.length, 1);
  assert.equal(changes[0].status, 'proposed');
  verify('first\n' + from);
});
