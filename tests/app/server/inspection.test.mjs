import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { handle } from '../../../app/server/inspection.mjs';

const url = new URL('http://localhost/api/inspection?projectId=p');
function database() {
  return {
    activeProjectId: 'p',
    projects: [
      {
        id: 'p',
        records: [
          { id: 'K', type: 'knowledge' },
          { id: 'X', type: 'other' },
        ],
        links: [],
        checklists: [{ id: 'C', items: [{ id: 'I', text: '旧' }] }],
      },
      { id: 'q', records: [{ id: 'Q', type: 'knowledge' }], links: [] },
    ],
  };
}
function check(call) {
  const get = () => call({ method: 'GET', url });
  const post = (body) => call({ method: 'POST', url, body });
  const input = {
    projectId: 'p',
    action: 'addItem',
    checklistId: 'C',
    text: '新',
    sourceKnowledgeId: 'K',
  };
  assert.equal(call({ method: 'GET', url: new URL('/', url) }), undefined);
  assert.throws(() => call({ method: 'GET', url: new URL('?projectId=q', url) }), /一致/);
  assert.throws(() => post({ ...input, projectId: 'q' }), /切り替わり/);
  const before = structuredClone(get());
  for (const sourceKnowledgeId of ['Q', 'X', 'missing']) {
    assert.throws(() => post({ ...input, sourceKnowledgeId }), /ナレッジ/);
    assert.deepEqual(get(), before);
  }
  const added = post(input);
  assert.equal(added.created, true);
  assert.equal(get().checklists[0].items[1].sourceKnowledgeId, 'K');
  assert.equal(post(input).created, false);
}
test('別プロジェクト、異種、未知の出典を拒否する', () => {
  let db = database();
  const storage = {
    readProjects: () => db,
    updateProjects: (_, fn) => {
      const copy = structuredClone(db);
      const result = fn(copy);
      db = copy;
      return result;
    },
  };
  check((req) => handle(req, storage, { createId: () => 'ITEM-A' }));
});
const require = createRequire(import.meta.url);
test(
  '共通登録簿に保存し、再読込で出典を確認する',
  {
    skip:
      !existsSync(new URL('../../../app/storage/projects.mjs', import.meta.url)) &&
      '共通基盤の統合後に実行',
  },
  (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'inspection-'));
    t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5 }));
    const c = { dir, root: dir };
    require('../../../app/storage/projects.mjs').updateProjects(c, (db) =>
      Object.assign(db, database()),
    );
    check((req) => handle({ ...req, c }));
    const post = (body) => handle({ method: 'POST', c, url, body: { projectId: 'p', ...body } });
    const get = () => handle({ method: 'GET', c, url });
    const table = post({
      action: 'create',
      title: '確認',
      purpose: 'review',
      items: [{ text: '必須' }],
    });
    const target = get().targets[0];
    const run = post({
      action: 'select',
      purpose: 'review',
      checklistId: table.id,
      targetId: target.id,
      targetHash: target.hash,
    });
    post({
      action: 'record',
      inspectionId: run.id,
      itemId: run.items[0].id,
      status: 'pass',
      location: 'save.js:2',
      reason: '空欄を拒否',
    });
    assert.equal(get().inspections[0].items[0].status, 'pass');
    const project = require('../../../app/storage/projects.mjs').readProjects(c).projects[0];
    assert.deepEqual(
      project.links.map((link) => link.toId),
      [target.id, table.id],
    );
  },
);
