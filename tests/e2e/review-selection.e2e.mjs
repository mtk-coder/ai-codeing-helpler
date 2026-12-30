import { browserTest as test } from '../helpers/browser-test.mjs';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { readFileSync } from 'node:fs';
import { git, launch, setup, patch, planFile, run } from '../helpers/review.mjs';
import { context } from '../../app/integrations/git.mjs';
import { readProjects } from '../../app/storage/projects.mjs';

test('工程承認POSTの保留中に別案件へ往復したら拒否し、再表示後だけ適用する', async (t) => {
  const a = setup(t);
  const b = setup(t);
  for (const { repo, aux } of [a, b]) {
    run(repo, 'start', planFile(aux));
    run(repo, 'propose', 'prepare', patch(aux, repo, 'initial\n', 'accepted\n'));
  }
  const { url, request } = await launch(t, a.repo);
  const post = async (data) => {
    const response = await request('/api/projects', {
      method: 'POST',
      headers: { Origin: url.origin, 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    });
    assert.equal(response.status, 200);
    return response.json();
  };
  const create = async (directory) =>
    (await post({ action: 'create', name: '同名', directory })).activeProjectId;
  const idB = await create(b.repo);
  const idA = await create(a.repo);
  const c = context(a.repo);
  const snapshot = ({ repo, file }) => [
    git(repo, 'rev-parse', 'HEAD'),
    git(repo, 'write-tree'),
    git(repo, 'status', '--porcelain'),
    readFileSync(file),
    readFileSync(context(repo).file),
  ];
  const before = [snapshot(a), snapshot(b), readProjects(c).projects];
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(15000);
  const held = Promise.withResolvers();
  await page.route('**/api/apply', (route) => held.resolve(route), { times: 1 });
  const approve = async () => {
    await page.locator('#confirmed').check();
    await page.locator('#apply').click();
  };
  const response = () => page.waitForResponse((r) => r.url().endsWith('/api/apply'));
  await page.goto(url.origin + '/review?view=cli' + url.hash);
  const refused = response();
  await approve();
  const route = await held.promise;
  const sent = route.request().postDataJSON();
  assert.equal(sent.activeProjectId, idA);
  assert.equal(sent.gitRoot, c.root);
  assert.equal(sent.selectionRevision, 2);
  await post({ action: 'switch', id: idB });
  await post({ action: 'switch', id: idA });
  await route.continue();
  assert.equal((await refused).status(), 409);
  assert.deepEqual([snapshot(a), snapshot(b), readProjects(c).projects], before);
  await page.reload();
  const accepted = response();
  await approve();
  const result = await accepted;
  assert.equal(result.request().postDataJSON().selectionRevision, 4);
  assert.equal(result.status(), 200);
  assert.equal(git(a.repo, 'show', ':note.txt'), 'accepted\n');
  assert.deepEqual(snapshot(b), before[1]);
});
