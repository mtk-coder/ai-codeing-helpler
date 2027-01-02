import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { chromium } from 'playwright';
import { context, snapshot } from '../../app/integrations/git.mjs';
import { instructionVersion, snapshotTargets } from '../../app/core/ai-results.mjs';
import { readProjects, updateProjects } from '../../app/storage/projects.mjs';
import { browserTest } from '../helpers/browser-test.mjs';
import { git, launch, patch, setup } from '../helpers/review.mjs';

for (const ai of [false, true])
  browserTest(
    (ai ? '保存済みAI結果' : '手動差分') + 'の初回・残承認は案件往復後に再確認する',
    async (t) => {
      const before = Array.from({ length: 24 }, (_, i) => i + '\n').join('');
      const after = 'first\n' + before.replace('23\n', 'last\n');
      const a = setup(t, 'note.txt', before);
      const b = setup(t, 'note.txt', before);
      const c = context(a.repo);
      const task = {
        id: 'TASK-1',
        title: '対象',
        dependsOn: [],
        specIds: [],
        stepId: null,
        planId: null,
      };
      const ids = { projectId: 'PROJECT-a', taskId: task.id };
      const instruction = {
        id: 'INSTRUCTION-1',
        taskId: task.id,
        ai: 'Codex',
        instruction: '先頭と末尾',
        ruleIds: ['RULE-1'],
        templateId: 'TEMPLATE-1',
        createdAt: new Date().toISOString(),
        policy: { allowedPaths: ['note.txt'], deniedPaths: [], maxFiles: 1, maxLines: 3 },
      };
      const itemId = 'ITEM-1';
      const checklistId = 'CHECKLIST-1';
      updateProjects(c, (db) => {
        db.activeProjectId = ids.projectId;
        db.projects.push(
          {
            id: ids.projectId,
            name: 'A',
            directory: c.root,
            tasks: [task],
            records: [task],
            links: [],
            aiRules: {
              rules: [{ id: 'RULE-1', title: '規約' }],
              templates: [{ id: 'TEMPLATE-1', title: '雛形' }],
              instructions: [instruction],
            },
            checklists: [
              {
                id: checklistId,
                title: '実装',
                purpose: 'implementation',
                items: [{ id: itemId, text: '範囲' }],
              },
            ],
          },
          { id: 'PROJECT-b', name: 'B', directory: b.repo, records: [], links: [] },
        );
      });
      const { url, request } = await launch(t, a.repo);
      const post = async (path, body, status = 200) => {
        const response = await request('/api/' + path, {
          method: 'POST',
          headers: { Origin: url.origin, 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        });
        assert.equal(response.status, status);
        return response.json();
      };
      const propose = async () => {
        const current = readFileSync(a.file, 'utf8');
        const diff = readFileSync(patch(a.aux, a.repo, current, after), 'utf8');
        const blocks = (current === before ? ['先頭', '末尾'] : ['末尾']).map((reason) => ({
          reason,
        }));
        const { id: analysisId } = await post('implementation/impact', {
          ...ids,
          targets: [{ file: 'note.txt' }],
        });
        const common = { ...ids, instructionId: instruction.id, checklistId };
        if (!ai)
          return post('implementation/propose', {
            ...common,
            patch: diff,
            annotations: blocks.map((row) => ({ ...row, itemId })),
          });
        const resultId = 'RESULT-' + analysisId;
        updateProjects(c, (db) => {
          const project = db.projects[0];
          (project.aiResults ??= []).push({
            ...ids,
            resultId,
            instructionId: instruction.id,
            ai: 'Codex',
            analysisId,
            status: 'success',
            ...snapshotTargets(project, task.id, instruction.policy, ['note.txt']),
            instructionVersion: instructionVersion(project, instruction),
            text: JSON.stringify({ patch: diff, blocks }),
          });
        });
        return post('implementation/propose', { ...common, resultId, itemId });
      };
      let change = await propose();
      const browser = await chromium.launch({
        executablePath: process.env.CHROMIUM_PATH || undefined,
      });
      t.after(() => browser.close());
      const page = await browser.newPage();
      const check = page.locator('#ai-review input').first();
      const submit = async () => {
        await check.check();
        await page.locator('#ai-review button.primary').click();
      };
      const response = () =>
        page.waitForResponse((r) => r.url().endsWith('/api/implementation/apply'));
      const gitState = ({ repo, file }) => [snapshot(context(repo)), readFileSync(file)];
      const state = () => [gitState(a), gitState(b), readProjects(c).projects];
      const untouched = gitState(b);
      if (ai && change.sourceVersion) {
        // 取込版なしの旧案を模擬する。表示・再読込では履歴を書き換えない。
        updateProjects(c, (db) => {
          delete db.projects[0].records.find((row) => row.id === change.id).sourceVersion;
        });
        const legacy = state();
        await page.goto(url.origin + '/review?view=blocks' + url.hash);
        await page.locator('#ai-review').filter({ hasText: '再分析' }).waitFor();
        assert.equal(await check.count(), 0);
        assert.deepEqual(state(), legacy);
        change = await propose();
        await page.reload();
      } else await page.goto(url.origin + '/review?view=blocks' + url.hash);
      for (let i = 0; i < 2; i++) {
        await check.waitFor();
        const { selectionRevision } = readProjects(c);
        const body = {
          ...ids,
          selectionRevision,
          gitRoot: c.root,
          changeId: change.id,
          digest: change.digest,
          approved: true,
          blockIds: [change.blocks[0].id],
        };
        const saved = state();
        for (const invalid of [
          undefined,
          null,
          String(selectionRevision),
          true,
          -1,
          0.5,
          Number.MAX_SAFE_INTEGER + 1,
          selectionRevision - 1,
        ])
          await post('implementation/apply', { ...body, selectionRevision: invalid }, 409);
        await post('implementation/apply', { ...body, gitRoot: b.repo }, 409);
        assert.deepEqual(state(), saved);

        const held = Promise.withResolvers();
        await page.route('**/api/implementation/apply', (route) => held.resolve(route), {
          times: 1,
        });
        const refused = response();
        await submit();
        const route = await held.promise;
        assert.deepEqual(route.request().postDataJSON(), body);
        for (const id of ['PROJECT-b', ids.projectId])
          await post('projects', { action: 'switch', id });
        await route.continue();
        assert.equal((await refused).status(), 409);
        await post('implementation/apply', body, 409);
        assert.deepEqual(state(), saved);
        await page.reload();
        // 取込時の根拠に世代が含まれる構成では、旧案を再利用せず残りだけを再提案する。
        if (ai && change.sourceVersion) {
          await page.locator('#ai-review').filter({ hasText: '再分析' }).waitFor();
          assert.equal(await check.count(), 0);
          assert.deepEqual(state(), saved);
          change = await propose();
          await page.reload();
        }
        const accepted = response();
        await submit();
        const result = await accepted;
        assert.equal(result.status(), 200);
        assert.equal(result.request().postDataJSON().changeId, change.id);
        assert.equal(result.request().postDataJSON().selectionRevision, selectionRevision + 2);
        change = await result.json();
        assert.equal(change.status, i === 0 ? 'proposed' : 'applied');
        assert.equal(git(a.repo, 'show', ':note.txt'), i === 0 ? 'first\n' + before : after);
        assert.deepEqual(gitState(b), untouched);
      }
      const changes = readProjects(c).projects[0].records.filter((r) => r.id.startsWith('CHANGE-'));
      assert.equal(changes.flatMap((row) => row.approvals).length, 2);
    },
  );
