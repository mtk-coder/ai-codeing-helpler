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
          { id: 'C', title: '確認' },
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
  check((req) =>
    handle(req, storage, {
      createId: () => 'ITEM-A',
      linkRecords: (project, link) => project.links.push(link),
    }),
  );
  assert.deepEqual(db.projects[0].links, [
    { fromId: 'K', toId: 'C', relation: 'contributesToChecklist' },
  ]);
});
const require = createRequire(import.meta.url);
const needsProjects =
  !existsSync(new URL('../../../app/storage/projects.mjs', import.meta.url)) &&
  '共通基盤の統合後に実行';

function legacyDatabase() {
  const db = database();
  const project = db.projects[0];
  project.records.push({ id: 'new', type: 'knowledge' }, { id: 'untouched', type: 'knowledge' });
  project.checklists[0].items = [
    { id: 'original', text: ' 元の観点 ', sourceKnowledgeId: 'K' },
    { id: 'other', text: '別の観点', sourceKnowledgeId: 'untouched' },
    { id: 'outside', text: '別プロジェクト', sourceKnowledgeId: 'Q' },
    { id: 'wrong', text: '異種', sourceKnowledgeId: 'X' },
    { id: 'missing', text: '不明', sourceKnowledgeId: 'unknown' },
    { id: 'manual', text: '手動' },
  ];
  return db;
}

function checkLegacy(post, read, firstSource) {
  const before = structuredClone(read());
  const items = before.checklists[0].items;
  const add = (item, sourceKnowledgeId = 'new') =>
    post({
      projectId: 'p',
      action: 'addItem',
      checklistId: 'C',
      text: item.text.trim(),
      sourceKnowledgeId,
    });
  for (const source of ['Q', 'X', 'unknown']) {
    assert.throws(() => add(items[0], source), /ナレッジ/);
  }
  for (const item of items.slice(2)) {
    assert.deepEqual(add(item), { item, created: false });
  }
  assert.deepEqual(read().links, before.links);
  const expected = [
    ...before.links,
    { fromId: 'K', toId: 'C', relation: 'contributesToChecklist' },
  ];
  for (const source of [firstSource, 'K', 'new']) {
    assert.deepEqual(add(items[0], source), { item: items[0], created: false });
    assert.deepEqual(read().links, expected);
    assert.deepEqual(read().checklists, before.checklists);
  }
}

test('旧項目と同文の追加では元の有効な出典だけを補完する', () => {
  const db = legacyDatabase();
  db.projects[0].links.push({ fromId: 'K', toId: 'C', relation: 'other' });
  const storage = { updateProjects: (_, fn) => fn(db) };
  const trace = { linkRecords: (project, link) => project.links.push(link) };
  checkLegacy(
    (body) => handle({ method: 'POST', url, body }, storage, trace),
    () => db.projects[0],
    'K',
  );
});

test(
  '旧項目の関連を同一保存処理で補い、再読込後も双方向に検索できる',
  { skip: needsProjects },
  (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'inspection-legacy-'));
    t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5 }));
    const c = { dir, root: dir };
    const { readProjects, updateProjects } = require('../../../app/storage/projects.mjs');
    const { related } = require('../../../app/core/trace.mjs');
    updateProjects(c, (db) => Object.assign(db, legacyDatabase()));
    const read = () => readProjects(c).projects[0];
    assert.deepEqual(
      related(read(), 'K').records.map((r) => r.id),
      ['K'],
    );
    checkLegacy((body) => handle({ method: 'POST', url, body, c }), read, 'new');
    for (const id of ['K', 'C']) {
      const result = related(read(), id);
      assert.deepEqual(result.records.map((r) => r.id).sort(), ['C', 'K']);
      assert.equal(result.links.filter((l) => l.relation === 'contributesToChecklist').length, 1);
    }
    assert.deepEqual(related(read(), 'new').links, []);
    assert.deepEqual(readProjects(c).projects[1], legacyDatabase().projects[1]);
  },
);

test(
  '共通登録簿に保存し、再読込で出典の関連と項目削除後の履歴を確認する',
  { skip: needsProjects },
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
    const read = () => require('../../../app/storage/projects.mjs').readProjects(c).projects[0];
    const { related } = require('../../../app/core/trace.mjs');
    const project = read();
    assert.deepEqual(
      project.links.filter((link) => link.fromId === run.id).map((link) => link.toId),
      [target.id, table.id],
    );
    const add = { action: 'addItem', checklistId: table.id, sourceKnowledgeId: 'K' };
    const before = read();
    const trace = require('../../../app/core/trace.mjs');
    assert.throws(
      () =>
        handle(
          { method: 'POST', c, url, body: { ...add, projectId: 'p', text: '未保存' } },
          undefined,
          {
            ...trace,
            linkRecords(project, link) {
              trace.linkRecords(project, link);
              throw new Error('関連登録失敗');
            },
          },
        ),
      /関連登録失敗/,
    );
    assert.deepEqual(read(), before);
    const first = post({ ...add, text: '空白' }).item;
    const second = post({ ...add, text: '改行' }).item;
    const linksFrom = (id) =>
      related(read(), id).links.filter(
        (link) => link.relation === 'contributesToChecklist' && link.toId === table.id,
      );
    const expected = [{ fromId: 'K', toId: table.id, relation: 'contributesToChecklist' }];
    assert.deepEqual(linksFrom('K'), expected);
    assert.deepEqual(linksFrom(table.id), expected);
    const update = { action: 'update', checklistId: table.id, purpose: 'review', title: '改名' };
    post({ ...update, items: [table.items[0], { id: second.id, text: '改行を拒否' }] });
    assert.deepEqual(linksFrom('K'), expected);
    const remaining = get().checklists.find((t) => t.id === table.id).items;
    assert.equal(
      remaining.some((item) => item.id === first.id),
      false,
    );
    assert.equal(remaining[1].sourceKnowledgeId, 'K');
    post({ ...update, items: [table.items[0]] });
    assert.deepEqual(linksFrom(table.id), []);
    post({ ...add, text: '再追加' });
    post({ action: 'delete', checklistId: table.id });
    assert.deepEqual(linksFrom('K'), []);
    assert.ok(read().links.some((link) => link.toId === table.id && link.relation === 'uses'));
    assert.ok(read().links.some((link) => link.toId === 'C' && link.fromId === 'K'));
  },
);
