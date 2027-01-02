import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setup, patch, git } from '../helpers/review.mjs';
import { analyze } from '../../app/services/review/spec-change.mjs';
import { handle as inspection } from '../../app/server/inspection.mjs';

const app = new URL('../../app/', import.meta.url);
const skip =
  ['core/ai-rules.mjs', 'core/trace.mjs', 'storage/projects.mjs', 'server/implementation.mjs'].some(
    (path) => !existsSync(new URL(path, app)),
  ) && '実装支援・共通基盤・AI規約の統合後に実行';

// どの用途でも、承認だけが進む間は人の確認を維持する。
for (const [partial, replace, purpose = 'review'] of [
  [true, false],
  [false, false],
  [true, true],
  [true, false, 'security'],
  [false, false, 'security'],
  [true, false, 'test'],
  [false, false, 'test'],
  [true, false, 'implementation'],
  [false, false, 'implementation'],
]) {
  test(
    (purpose === 'review' ? '' : '用途 ' + purpose + ' の') +
      (replace ? '部分承認後の別ファイル再提案' : partial ? '部分承認後の全承認' : '一括承認') +
      'で確認結果と履歴を維持する',
    { skip },
    async (t) => {
      const { handle } = await import(new URL('server/implementation.mjs', app));
      const { updateProjects, readProjects } = await import(new URL('storage/projects.mjs', app));
      const from = Array.from({ length: 24 }, (_, i) => i + '\n').join('');
      const to = 'new\n' + from.replace('23\n', 'end\n');
      const { repo, aux } = setup(t, 'note.txt', from);
      const c = { dir: aux, root: repo };
      const task = { id: 'TASK-A', title: '編集', stepId: null, planId: null, specIds: [] };
      if (replace) {
        writeFileSync(join(repo, 'next.txt'), 'a\n');
        git(repo, 'add', '--', 'next.txt');
        task.specIds = ['SPEC-a'];
      }
      const projectId = 'PROJECT-A',
        checklistId = 'CHECKLIST-A',
        instructionId = 'INSTRUCTION-A';
      updateProjects(c, (db) => {
        db.activeProjectId = projectId;
        db.projects.push({
          id: projectId,
          directory: repo,
          records: [task],
          tasks: [task],
          links: [],
          checklists: [
            { id: checklistId, purpose: 'implementation', items: [{ id: 'ITEM-A', text: '範囲' }] },
          ],
          aiRules: {
            instructions: [
              {
                id: instructionId,
                taskId: task.id,
                ai: 'Codex',
                instruction: '変更',
                policy: {
                  allowedPaths: replace ? ['note.txt', 'next.txt'] : ['note.txt'],
                  deniedPaths: [],
                  maxFiles: 1,
                  maxLines: 3,
                },
              },
            ],
          },
        });
        if (replace) {
          const p = db.projects[0];
          const spec = { id: 'SPEC-a', type: 'SPEC', title: '仕様', content: '変更後' };
          p.records.push(spec);
          p.documents = [spec];
          p.specRevisions = {
            [spec.id]: { id: spec.id, projectId, revision: 'rev', content: '変更前' },
          };
        }
      });
      const implement = (path, body) =>
        handle({
          c,
          method: 'POST',
          url: new URL('http://localhost/api/implementation/' + path),
          body: { projectId, taskId: task.id, ...body },
        });
      const inspect = (body) =>
        inspection({
          c,
          method: body ? 'POST' : 'GET',
          url: new URL('http://localhost/api/inspection'),
          body: { projectId, ...body },
        });
      await implement('impact', { targets: [{ file: 'note.txt' }] });
      const proposal = {
        patch: readFileSync(patch(aux, repo, from, to), 'utf8'),
        instructionId,
        checklistId,
        annotations: ['先頭', '末尾'].map((reason) => ({ reason, itemId: 'ITEM-A' })),
      };
      const table = inspect({
        action: 'create',
        purpose,
        title: '確認',
        items: [{ text: '先頭' }, { text: '末尾' }],
      });
      const start = (id) =>
        inspect({
          action: 'select',
          purpose,
          checklistId: table.id,
          targetId: id,
          targetHash: inspect().targets.find((x) => x.id === id).hash,
        });
      const previous = await implement('propose', proposal);
      start(previous.id);
      const change = await implement('propose', proposal);
      const run = start(change.id);
      const results = ['pass', 'fail'].map((status, i) => ({
        action: 'record',
        inspectionId: run.id,
        itemId: run.items[i].id,
        status,
        location: 'note.txt:' + i,
        reason: status,
      }));
      for (const result of results) inspect(result);
      const legacy = start(change.id);
      updateProjects(c, (db) => {
        delete db.projects[0].inspections.at(-1).reviewBasis;
      });
      inspect({ ...results[1], inspectionId: legacy.id });
      // 照合用の情報がないまま、以前の版で承認が進んだ記録。
      const lost = start(change.id);
      const history = inspect().inspections;
      const approve = (record, blocks) =>
        implement('apply', {
          gitRoot: c.root,
          changeId: record.id,
          digest: record.digest,
          selectionRevision: 1,
          approved: true,
          blockIds: blocks.map((b) => b.id),
        });
      function verify() {
        const rows = inspect().inspections;
        assert.equal(rows[0].needsReview, true);
        assert.equal(rows[1].needsReview, false);
        assert.equal(rows[2].needsReview, false, '更新後に承認した記録は維持する');
        assert.equal(rows[3].needsReview, partial, '照合できない記録は有効に戻さない');
        assert.deepEqual(
          rows.map((x) => x.items),
          history.map((x) => x.items),
        );
        inspect(results[1]);
      }
      let current = change;
      if (partial) {
        current = await approve(change, [change.blocks[0]]);
        assert.notEqual(current.digest, change.digest);
        updateProjects(c, (db) => {
          delete db.projects[0].inspections.find((r) => r.id === lost.id).reviewBasis;
        });
        verify();
      }
      if (replace) {
        await implement('impact', { targets: [{ file: 'next.txt' }] });
        const next = await implement('propose', {
          ...proposal,
          patch: readFileSync(patch(aux, repo, 'a\n', 'b\n', 'next.diff', 'next.txt'), 'utf8'),
          annotations: proposal.annotations.slice(0, 1),
        });
        const p = readProjects(c).projects[0];
        const code = analyze(p, 'SPEC-a').targets.filter((t) => t.kind === 'コード');
        assert.deepEqual(
          code.map((t) => t.id),
          [change.id, next.id],
        );
        assert.match(code[0].reason, /再提案前の反映記録/);
        assert.equal(code[0].location, change.blocks[0].file + ' ' + change.blocks[0].range);
        assert.match(code[1].location, /next.txt/);
        assert.deepEqual(p.records.find((r) => r.id === change.id).approvals, current.approvals);
        return;
      }
      const applied = await approve(current, current.blocks);
      assert.equal(applied.status, 'applied');
      verify();
      const before = readProjects(c).projects[0].records.find((r) => r.id === change.id);
      for (const changes of [
        { status: 'superseded' },
        { patch: 'changed' },
        { instruction: { ...before.instruction, instruction: '別の条件' } },
      ]) {
        updateProjects(c, (db) => {
          const records = db.projects[0].records;
          records[records.findIndex((r) => r.id === change.id)] = { ...before, ...changes };
        });
        assert.equal(inspect().inspections[1].needsReview, true);
        assert.throws(() => inspect(results[0]), /再選択/);
      }
    },
  );
}
