import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { setup, patch } from '../helpers/review.mjs';
import { handle } from '../../app/server/testing.mjs';
import { digest } from '../../app/core/patch.mjs';

const implementation = new URL('../../app/server/implementation.mjs', import.meta.url);
const storage = new URL('../../app/storage/projects.mjs', import.meta.url);
const rules = new URL('../../app/core/ai-rules.mjs', import.meta.url);
test(
  '実装の部分承認と全承認で合否と履歴を保ち、再提案で失効する',
  {
    skip: ![implementation, storage, rules].every((url) => existsSync(url)),
  },
  async (t) => {
    const { handle: implement } = await import(implementation);
    const { updateProjects, readProjects } = await import(storage);
    const from = Array.from({ length: 24 }, (_, i) => i + '\n').join('');
    const to = 'new\n' + from.replace('23\n', 'end\n');
    const { repo, aux, file } = setup(t, 'note.txt', from);
    const c = { dir: aux, root: repo, file: join(aux, 'state.json') };
    const projectId = 'PROJECT-1',
      taskId = 'TASK-1',
      designId = 'DESIGN-1',
      specIds = ['SPEC-1'];
    const task = { id: taskId, title: '変更', specIds, planId: null, stepId: null, dependsOn: [] };
    const project = {
      id: projectId,
      directory: repo,
      tasks: [task],
      links: [],
      records: [
        task,
        ...[designId, ...specIds, 'CHECKLIST-2'].map((id) => ({ id, title: id, specIds })),
      ],
      checklists: ['implementation', 'test'].map((purpose, i) => ({
        id: 'CHECKLIST-' + (i + 1),
        purpose,
        items: [{ id: 'ITEM-' + (i + 1), text: '保存' }],
      })),
      aiRules: {
        instructions: [
          {
            id: 'INSTRUCTION-1',
            ai: 'Codex',
            instruction: '修正',
            taskId,
            policy: { allowedPaths: ['note.txt'], deniedPaths: [], maxFiles: 1, maxLines: 3 },
          },
        ],
      },
    };
    updateProjects(c, (db) => {
      db.activeProjectId = projectId;
      db.projects.push(project);
    });
    const post = (action, data) =>
      implement({
        c,
        method: 'POST',
        url: new URL('http://localhost/api/implementation/' + action),
        body: { projectId, taskId, ...data },
      });
    await post('impact', { targets: [{ file: 'note.txt' }] });
    const proposal = {
      patch: readFileSync(patch(aux, repo, from, to), 'utf8'),
      instructionId: 'INSTRUCTION-1',
      checklistId: 'CHECKLIST-1',
      annotations: ['先頭', '末尾'].map((reason) => ({ reason, itemId: 'ITEM-1' })),
    };
    const api = (path = '', body) =>
      handle({
        c,
        method: body ? 'POST' : 'GET',
        url: new URL('http://localhost/api/testing' + path + '?projectId=' + projectId),
        body,
      });
    function execute(changeId) {
      const { cases } = api('/generate', {
        projectId,
        changeId,
        designId,
        selectedItems: [{ checklistId: 'CHECKLIST-2', itemId: 'ITEM-2' }],
        scenarios: [
          {
            title: '保存',
            itemId: 'ITEM-2',
            input: 1,
            expected: 1,
            steps: ['保存'],
            precondition: '設定',
            kinds: ['unit', 'integration'],
          },
        ],
      });
      return cases.map((row, i) => api('/record', { projectId, caseId: row.id, actual: i + 1 }));
    }
    const first = await post('propose', proposal);
    const past = execute(first.id);
    const change = await post('propose', proposal);
    const runs = execute(change.id);
    // 登録簿の複製だけを変更し、実際の承認処理とは分けて照合する。
    function inspect(edit) {
      const db = readProjects(c);
      const p = db.projects[0];
      const proposal = p.records.find((r) => r.id === change.id);
      edit(p, proposal, p.testCases[2]);
      return handle(
        { c, method: 'GET', url: new URL('http://localhost/api/testing?projectId=' + projectId) },
        { readProjects: () => db },
      ).cases[2];
    }
    function legacy(_p, _change, row) {
      for (const key of [
        'approvalHash',
        'conditionsHash',
        'patchDigest',
        'fragments',
        'approvalCount',
      ])
        delete row[key];
    }
    const approve = (r) =>
      post('apply', {
      gitRoot: c.root,
        changeId: r.id,
        digest: r.digest,
        blockIds: [r.blocks[0].id],
        selectionRevision: 1,
        approved: true,
      });
    function verify() {
      const rows = api().cases;
      assert.deepEqual(
        rows.map((r) => r.status),
        ['pending', 'pending', 'passed', 'failed'],
      );
      assert.deepEqual(
        rows.map((r) => r.needsReview),
        [true, true, false, false],
      );
      assert.deepEqual(
        rows.flatMap((r) => r.runs),
        [...past, ...runs],
      );
    }
    verify();
    assert.equal(inspect(legacy).status, 'passed');
    const partial = await approve(change);
    assert.notEqual(partial.digest, change.digest);
    assert.equal(readFileSync(file, 'utf8'), 'new\n' + from);
    verify();
    // 旧版には部分承認で消えた差分を照合する情報がない。
    assert.equal(inspect(legacy).status, 'pending');
    for (const edit of [
      (_, r) => {
        r.patch = r.patch.replace('+end', '+changed');
        r.digest = digest(r.patch);
      },
      (_, r) => {
        r.status = 'cancelled';
      },
      (_, r) => {
        r.instruction.instruction = '別の指示';
      },
      (p) => {
        p.documents = [{ id: designId, content: '新設計' }];
      },
      (p) => {
        p.checklists[1].items[0].text = '新しい条件';
      },
      (_, r, row) => {
        row.expected = 2;
      },
    ]) {
      const stale = inspect(edit);
      assert.equal(stale.status, 'pending');
      assert.equal(stale.needsReview, true);
      assert.deepEqual(stale.runs, [runs[0]]);
    }
    const beforeFinal = readProjects(c).projects[0].records.find((r) => r.id === change.id);
    const applied = await approve(partial);
    assert.equal(applied.status, 'applied');
    assert.equal(readFileSync(file, 'utf8'), to);
    verify();
    assert.equal(inspect(legacy).status, 'pending');
    // 最終承認直前に記録した旧形式のハッシュなら厳密に復元できる。
    assert.equal(
      inspect((p, r, row) => {
        legacy(p, r, row);
        row.sourceHash = digest(
          JSON.stringify([beforeFinal, p.records.find((d) => d.id === designId), null]),
        );
      }).status,
      'passed',
    );
  },
);
