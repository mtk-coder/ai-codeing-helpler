import { test } from 'node:test';
import assert from 'node:assert/strict';
import { digest } from '../../../../app/core/patch.mjs';
import { applyInspection, overview } from '../../../../app/services/inspection/checklists.mjs';

let n = 0;
const trace = {
  createId: (prefix) => prefix + '-' + ++n,
  upsertRecord: (p, r) => {
    p.records = p.records.filter((x) => x.id !== r.id).concat(r);
  },
  linkRecords: (p, l) => p.links.push(l),
};

test('どの用途でも承認進行だけを許容し、未承認分や検証条件の変更では再確認する', () => {
  const parts = ['a', 'b'].map(
    (name) => 'diff --git a/' + name + ' b/' + name + '\n@@ -1 +1 @@\n-old\n+' + name + '\n',
  );
  const patch = parts.join('');
  const blocks = parts.map((part, index) => ({
    id: digest(part),
    reason: '修正' + index,
    file: part.split('\n')[0],
  }));
  const files = ['a', 'b'].map((path) => ({ path, added: 1, removed: 1 }));
  const change = {
    id: 'CHANGE-1',
    status: 'proposed',
    approvals: [],
    patch,
    digest: digest(patch),
    blocks,
    files,
    checklist: { id: 'C' },
    impact: { id: 'A' },
  };
  const p = { records: [change], links: [] };
  const apply = (input) => applyInspection(p, input, trace);
  for (const purpose of ['review', 'security', 'test', 'implementation']) {
    const table = apply({ action: 'create', purpose, title: '確認', items: [{ text: '入力' }] });
    apply({
      action: 'select',
      purpose,
      checklistId: table.id,
      targetId: change.id,
      targetHash: overview(p).targets[0].hash,
    });
  }
  const first = {
    changeId: change.id,
    digest: change.digest,
    blocks: [blocks[0]],
    files: [files[0]],
  };
  const partial = {
    ...change,
    approvals: [first],
    patch: parts[1],
    digest: digest(parts[1]),
    blocks: [blocks[1]],
    files: [files[1]],
  };
  p.records[0] = partial;
  assert.deepEqual(
    overview(p).inspections.map((x) => x.needsReview),
    [false, false, false, false],
  );
  const modified = parts[1].replace('+b', '+z');
  for (const changes of [
    { patch: modified, digest: digest(modified) },
    { digest: 'changed' },
    { impact: { id: 'B' } },
    { checklist: { id: 'D' } },
    { status: 'invalidated' },
    { status: 'superseded' },
    { approvals: [] },
    { blocks: [{ ...blocks[1], reason: '別の根拠' }] },
  ]) {
    p.records[0] = { ...partial, ...changes };
    assert.ok(overview(p).inspections.every((x) => x.needsReview));
  }
});

for (const change of ['content', 'version', 'superseded']) {
  test(change + ' の変更で過去の確認を失効し再保存を拒否する', () => {
    const target = { id: change === 'superseded' ? 'CHANGE-A' : 'DESIGN-A', title: '保存' };
    const doc = { ...target, content: '旧', version: 1 };
    const p = { records: [target], links: [], documents: change === 'superseded' ? [] : [doc] };
    const apply = (input) => applyInspection(p, input, trace);
    const table = apply({
      action: 'create',
      purpose: 'review',
      title: '確認',
      items: [{ text: '必須' }],
    });
    const select = {
      action: 'select',
      checklistId: table.id,
      purpose: 'review',
      targetId: target.id,
      targetHash: overview(p).targets[0].hash,
    };
    const run = apply(select);
    const result = {
      action: 'record',
      inspectionId: run.id,
      itemId: run.items[0].id,
      status: 'pass',
      location: 'a:1',
      reason: '確認済み',
    };
    apply(result);
    if (change === 'superseded') target.status = 'superseded';
    else if (change === 'content') doc.content = '新';
    else doc.version++;
    const state = overview(p);
    assert.equal(state.inspections[0].needsReview, true);
    assert.throws(() => apply({ ...result, status: 'fail' }), /再選択/);
    assert.equal(run.items[0].status, 'pass');
    assert.throws(() => apply(select), /変更|見つかりません/);
    if (change === 'superseded') assert.deepEqual(state.targets, []);
    else
      assert.equal(
        apply({ ...select, targetHash: state.targets[0].hash }).items[0].status,
        'pending',
      );
  });
}

test('70項目の表を改名し、変更した項目だけを更新する', () => {
  const p = { records: [], links: [] };
  const apply = (input) => applyInspection(p, input, trace);
  const table = apply({
    action: 'create',
    purpose: 'test',
    title: '確認',
    items: Array.from({ length: 70 }, (_, i) => ({ text: String(i) })),
  });
  const before = structuredClone(table.items);
  const update = {
    action: 'update',
    purpose: 'test',
    title: '改名',
    checklistId: table.id,
    changes: [],
  };
  apply(update);
  assert.equal(table.title, '改名');
  assert.deepEqual(table.items, before);
  apply({
    ...update,
    changes: [
      { id: before[0].id, remove: true },
      { id: before[1].id, text: '編集' },
      { text: '追加' },
    ],
  });
  assert.equal(table.items.length, 70);
  assert.deepEqual(table.items[0], { id: before[1].id, text: '編集' });
  assert.equal(table.items.at(-1).text, '追加');
  assert.throws(
    () => apply({ ...update, changes: [{ id: before[0].id, remove: true }] }),
    /見つかりません/,
  );
});
for (const purpose of ['implementation', 'review', 'security', 'test']) {
  test(purpose + ' の表管理、選択、判定、再確認', () => {
    const target = { id: 'CHANGE-A', title: '保存', specIds: ['SPEC-A', 'SPEC-B'], hash: 'v1' };
    const p = { records: [target], links: [] };
    const apply = (input) => applyInspection(p, input, trace);
    const create = {
      action: 'create',
      title: '入力',
      purpose,
      items: [{ text: '必須' }, { text: '文字数' }],
    };
    assert.throws(() => apply({ ...create, purpose: 'other' }), /用途/);
    assert.throws(() => apply({ ...create, items: [] }), /項目/);
    const { id: checklistId, items } = apply(create);
    const select = {
      action: 'select',
      purpose,
      checklistId,
      targetId: target.id,
      targetHash: overview(p).targets[0].hash,
    };
    assert.throws(
      () => apply({ ...select, purpose: purpose === 'test' ? 'review' : 'test' }),
      /用途/,
    );
    assert.throws(() => apply({ ...select, targetHash: 'old' }), /変更/);
    const run = apply(select);
    assert.deepEqual(run.specIds, target.specIds);
    assert.deepEqual(
      p.links.map((x) => x.toId),
      [target.id, checklistId],
    );
    const record = {
      action: 'record',
      inspectionId: run.id,
      itemId: items[0].id,
      status: 'fail',
      location: 'a.js:3',
      reason: '空欄を許可',
    };
    for (const field of ['itemId', 'status', 'location', 'reason'])
      assert.throws(() => apply({ ...record, [field]: ' ' }));
    assert.equal(run.items[0].status, 'pending');
    apply(record);
    assert.equal(run.items[0].reason, record.reason);
    assert.equal(run.items[0].location, record.location);
    assert.equal(run.items[1].status, 'pending');
    apply({ ...record, itemId: items[1].id, status: 'pass', reason: '上限あり' });
    const update = {
      ...create,
      action: 'update',
      checklistId,
      items: [{ id: items[0].id, text: '空白' }],
    };
    assert.throws(() => apply({ ...update, items: [items[0], items[0]] }), /重複/);
    assert.equal(apply(update).items[0].id, items[0].id);
    assert.equal(run.items[0].text, '必須');
    target.hash = 'v2';
    assert.equal(overview(p).inspections[0].needsReview, true);
    assert.throws(() => apply(record), /再選択/);
    const next = apply({ ...select, targetHash: overview(p).targets[0].hash });
    assert.equal(next.items[0].status, 'pending');
    apply({ action: 'delete', checklistId });
    assert.equal(p.checklists.length, 0);
    assert.throws(() => apply(select), /観点表/);
    assert.equal(overview(p).inspections[0].items[1].status, 'pass');
    assert.notEqual(apply(create).id, checklistId);
  });
}

test('ナレッジの出典を保持し、同一表内だけ重複を防ぐ', () => {
  const p = { links: [], records: ['K1', 'K2'].map((id) => ({ id, type: 'knowledge' })) };
  const apply = (input) => applyInspection(p, input, trace);
  const create = () =>
    apply({ action: 'create', purpose: 'test', title: '確認', items: [{ text: '必須' }] });
  const table = create();
  const add = { action: 'addItem', checklistId: table.id, text: ' 空白 ', sourceKnowledgeId: 'K1' };
  const { item, created } = apply(add);
  assert.ok(created);
  assert.equal(item.text, '空白');
  assert.deepEqual(apply({ ...add, text: '空白', sourceKnowledgeId: 'K2' }), {
    item,
    created: false,
  });
  assert.equal(item.sourceKnowledgeId, 'K1');
  const link = { fromId: 'K1', toId: table.id, relation: 'contributesToChecklist' };
  assert.deepEqual(p.links, [link]);
  assert.equal(apply({ ...add, text: '必須', sourceKnowledgeId: 'K2' }).created, false);
  assert.deepEqual(p.links, [link]);
  assert.equal(apply({ ...add, checklistId: create().id }).created, true);
  const otherLink = p.links[1];
  const another = apply({ ...add, sourceKnowledgeId: 'K2', text: '文字数' }).item;
  const update = { action: 'update', checklistId: table.id, purpose: 'test', title: '確認' };
  apply({ ...update, items: [item, another] });
  assert.equal(p.links.length, 3);
  apply({ ...update, items: [item] });
  assert.deepEqual(p.links, [link, otherLink]);
  apply({ action: 'delete', checklistId: table.id });
  assert.deepEqual(p.links, [otherLink]);
});

test('新旧タスクで手動・工程・案件・唯一の候補を順に照合し、無効な指定は保持する', () => {
  const task = { id: 'T&1', planId: 'P', stepId: 'S', title: 'テスト' };
  const p = {
    id: 'p',
    records: [{ ...task }],
    links: [],
    tasks: [task],
    plans: [{ id: 'P', steps: [{ id: 'S', title: 'レビュー' }] }],
    defaults: { checklistIds: {} },
  };
  const apply = (input) => applyInspection(p, input, trace);
  const create = (title, purpose = 'implementation') =>
    apply({ action: 'create', title, purpose, items: [{ text: '確認' }] }).id;
  const first = create('基本');
  const current = () => overview(p).taskChecklists[0];
  assert.equal(current().checklistId, first);
  assert.equal(current().settingsUrl, '/inspection?taskId=T%261&purpose=implementation');
  const other = create('別');
  const review = create('レビュー', 'review');
  const assign = (checklistId, stepId) =>
    apply({ action: 'assign', taskId: task.id, purpose: 'implementation', checklistId, stepId });
  assert.equal(current().source, 'missing');
  for (const id of [null, review, 'foreign']) {
    p.defaults.checklistIds.implementation = id;
    assert.equal(current().checklistId, null);
    assert.equal(current().title, null);
    if (id) assert.throws(() => assign(id), /用途/);
  }
  p.defaults.checklistIds.implementation = first;
  assert.equal(current().checklistId, first);
  assert.throws(() => assign(first, 'wrong'), /工程/);
  assert.equal(assign(other, 'S').checklistId, other);
  assert.match(current().reason, /工程/);
  assert.equal(assign(first).source, 'manual');
  p.defaults.checklistIds.implementation = other;
  p.tasks.push({ id: 'new', title: '追加' });
  assert.equal(overview(p).taskChecklists.length, 8);
  assert.equal(overview(p).taskChecklists[4].checklistId, other);
  const run = apply({
    action: 'select',
    checklistId: first,
    purpose: 'implementation',
    targetId: task.id,
    targetHash: overview(p).targets[0].hash,
  });
  apply({
    action: 'record',
    inspectionId: run.id,
    itemId: run.items[0].id,
    status: 'pass',
    location: 'a',
    reason: 'ok',
  });
  const before = structuredClone(overview(p).inspections);
  apply({ action: 'delete', checklistId: first });
  assert.equal(current().source, 'missing');
  assert.equal(task.checklistIds.implementation, first);
  assert.equal(assign(null).checklistId, other);
  assert.equal(assign(null, 'S').source, 'auto');
  p.defaults.checklistIds.implementation = first;
  assert.equal(current().source, 'missing');
  delete p.defaults.checklistIds.implementation;
  assert.equal(current().checklistId, other);
  // 確認の内容は変えない。使った表を削除した場合だけ、履歴に理由を示す。
  const gone = (run) => (p.checklists.some((t) => t.id === run.checklistId) ? null : 'deleted');
  assert.deepEqual(
    overview(p).inspections,
    before.map((run) => ({ ...run, needsReview: !!gone(run), tableChange: gone(run) })),
  );
});

test('多数行を逆順の差分で同長更新しても順序・出典・履歴を保持し重複IDを拒否する', () => {
  const p = { id: 'P', records: [{ id: 'T', title: '対象' }], links: [] };
  const apply = (input) => applyInspection(p, input, trace);
  const fields = { purpose: 'test', title: '一覧' };
  const table = apply({
    action: 'create',
    ...fields,
    items: Array.from({ length: 10000 }, (_, i) => ({ text: '旧' + i })),
  });
  table.items[0].sourceKnowledgeId = 'K';
  const before = table.items;
  const run = apply({
    action: 'select',
    purpose: 'test',
    checklistId: table.id,
    targetId: 'T',
    targetHash: overview(p).targets[0].hash,
  });
  const update = { action: 'update', ...fields, checklistId: table.id };
  const changes = before.map(({ id }, i) => ({ id, text: '新' + i })).reverse();
  apply({ ...update, changes });
  assert.deepEqual(
    table.items,
    before.map((row, i) => ({ ...row, text: '新' + i })),
  );
  assert.equal(run.items[0].text, '旧0');
  for (const key of ['items', 'changes']) {
    assert.throws(() => apply({ ...update, [key]: [changes[0], changes[0]] }), /重複/);
  }
  apply({ ...update, items: changes });
  assert.equal(table.items[0].id, before.at(-1).id);
});

test('全行再編集の32 MiB境界で追加を検査し、超過時の出典・表と既存の差分更新を守る', () => {
  const fields = { purpose: 'review', title: '大きな表' };
  const p = { id: 'P', records: [{ id: 'K', type: 'knowledge' }], links: [] };
  const apply = (input) => applyInspection(p, input, trace);
  const base = {
    action: 'create',
    projectId: p.id,
    ...fields,
    items: [{ text: '元' }, { text: '追' }],
  };
  const room = 33554432 - 65 - 49 * 2 - Buffer.byteLength(JSON.stringify(base));
  const text = '元' + 'x'.repeat(room);
  const table = { id: 'C', ...fields, items: [{ id: 'I', text }] };
  p.checklists = [table];
  const update = { action: 'update', checklistId: 'C', ...fields };
  const add = { action: 'addItem', checklistId: 'C', sourceKnowledgeId: 'K' };
  for (const input of [
    { ...add, text: '追1' },
    { ...update, changes: [{ text: '追1' }] },
    { ...update, items: [...table.items, { text: '追1' }] },
  ]) {
    assert.throws(() => apply(input), /32 MiB.*分け/);
    assert.deepEqual(p.links, []);
    assert.deepEqual(table.items, [{ id: 'I', text }]);
  }
  apply({ ...add, text: '追' });
  assert.equal(table.items.length, 2);
  const id = table.items[1].id;
  apply({ ...update, changes: [{ id, text: '追1' }] });
  assert.equal(table.items[1].text, '追1');
  assert.equal(apply({ ...add, text: '追1' }).created, false);
  apply({ ...update, changes: [{ id, remove: true }] });
  assert.equal(table.items.length, 1);
});

test('16 MiBに収まる新規でも全行の再編集が32 MiBを超えると登録しない', () => {
  const p = { id: 'P', records: [], links: [], checklists: [] };
  const input = {
    action: 'create',
    projectId: 'P',
    title: '大量',
    purpose: 'test',
    items: Array(550000).fill({ text: 'x' }),
  };
  assert.ok(Buffer.byteLength(JSON.stringify(input)) < 16777216);
  assert.throws(() => applyInspection(p, input, trace), /32 MiB.*分け/);
  assert.deepEqual(p.checklists, []);
  assert.deepEqual(p.records, []);
});

test('タスク設定は、それぞれのタスクが所属する計画を返す', () => {
  const tasks = ['a', 'b'].map((id) => ({ id: 'TASK-' + id, title: id, planId: 'PLAN-' + id }));
  const plans = ['a', 'b'].map((id) => ({ id: 'PLAN-' + id, title: id, steps: [] }));
  const { taskSettings } = overview({ id: 'PROJECT-a', name: '案件', records: [], tasks, plans });
  assert.deepEqual(
    taskSettings.map(({ taskId, planId }) => [taskId, planId]),
    [
      ['TASK-a', 'PLAN-a'],
      ['TASK-b', 'PLAN-b'],
    ],
  );
});

test('どの用途でも観点表の変更と削除を履歴に示し、古い判定を保存しない', () => {
  for (const purpose of ['review', 'security', 'implementation', 'test']) {
    const project = { id: 'P', records: [{ id: 'DESIGN-a', title: '設計' }], links: [] };
    const call = (body) => applyInspection(project, body, trace);
    const table = call({
      action: 'create',
      title: '表',
      purpose,
      items: [{ text: '観点1' }, { text: '観点2' }],
    });
    const run = call({
      action: 'select',
      purpose,
      checklistId: table.id,
      targetId: 'DESIGN-a',
      targetHash: overview(project).targets[0].hash,
    });
    const record = () =>
      call({
        action: 'record',
        inspectionId: run.id,
        itemId: run.items[0].id,
        status: 'pass',
        location: '1行目',
        reason: '理由',
      });
    const state = () => {
      const { needsReview, tableChange } = overview(project).inspections[0];
      return [needsReview, tableChange];
    };
    const update = (title, items) =>
      call({ action: 'update', checklistId: table.id, title, purpose, items });
    const items = table.items.map(({ id, text }) => ({ id, text }));
    assert.deepEqual(state(), [false, null]);
    // 表の名前と並び順だけの変更では、判定を古くしない。
    update('改名', items.toReversed());
    assert.deepEqual(state(), [false, null]);
    record();
    for (const next of [
      [{ ...items[0], text: '変更' }, items[1]],
      [items[0]],
      [...items, { text: '追加' }],
    ]) {
      const saved = structuredClone(project);
      update('改名', next);
      assert.deepEqual(state(), [true, 'changed']);
      assert.throws(record, /観点表が変更/);
      Object.assign(project, saved);
    }
    // 対象の設計書は、索引と本文のどちらが変わっても古くする。
    for (const change of [
      () => void (project.records[0].title = '別の設計'),
      () => void (project.documents = [{ id: 'DESIGN-a', content: '別の本文' }]),
      () => void (project.records[0].status = 'superseded'),
      () => void project.records.shift(),
    ]) {
      const saved = structuredClone(project);
      change();
      assert.deepEqual(state(), [true, null]);
      assert.throws(record, /対象が変更/);
      delete project.documents;
      Object.assign(project, saved);
    }
    call({ action: 'delete', checklistId: table.id });
    assert.deepEqual(state(), [true, 'deleted']);
  }
});
