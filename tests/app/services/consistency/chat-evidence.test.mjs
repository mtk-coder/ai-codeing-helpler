import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  collectChatEvidence,
  validateChatEvidence,
} from '../../../../app/services/consistency/chat-evidence.mjs';

const input = { projectId: 'A', taskId: 'T', ruleIds: ['R'] };
function fixture() {
  const task = { id: 'T', title: '保存', planId: 'P', stepId: 'D', specIds: ['S'] };
  const table = {
    id: 'CL-1',
    purpose: 'implementation',
    items: [{ id: 'IT-2', text: '保存前の検証' }],
  };
  const project = {
    id: 'A',
    tasks: [task],
    plans: [{ id: 'P', steps: [{ id: 'D' }] }],
    documents: [{ id: 'S', title: '入力', type: 'SPEC', content: '# 必須\r\n\r\n空欄は拒否' }],
    checklists: [table],
    aiRules: { rules: [{ id: 'R', text: '検証後に保存' }] },
  };
  const db = {
    activeProjectId: 'A',
    selectionRevision: 0,
    projects: [project, { ...structuredClone(project), id: 'B' }],
  };
  return { db, task, table, project };
}
function validate(db, snapshot, evidenceIds = snapshot.evidence.map((e) => e.id)) {
  return validateChatEvidence(db, { snapshot, evidenceIds });
}
test('設計参照がオフなら関連する設計の本文・名称・IDを根拠に含めない', () => {
  const { db, project } = fixture();
  project.documents.push({
    id: 'DESIGN-other',
    type: 'DESIGN',
    specIds: ['S'],
    title: 'other-design',
    get content() {
      return assert.fail('設計本文を参照');
    },
  });
  project.toolSettings = { revision: 1, disabled: ['search_design'] };
  const result = collectChatEvidence(db, input);
  assert.ok(result.issues.some((i) => i.kind === 'design'));
  assert.doesNotMatch(JSON.stringify(result), /DESIGN-other|other-design/);
  assert.equal(validate(db, result).ok, false);
});
test('切替世代0を保存し、別案件と元案件への復帰を拒否', () => {
  const { db } = fixture();
  const snapshot = collectChatEvidence(db, input);
  assert.equal(snapshot.selectionRevision, 0);
  assert.deepEqual(validate(db, snapshot), { ok: true, issues: [] });
  db.activeProjectId = 'B';
  assert.equal(validate(db, snapshot).ok, false);
  assert.deepEqual(collectChatEvidence(db, input).evidence, []);
  db.activeProjectId = 'A';
  db.selectionRevision = 2;
  assert.notEqual(collectChatEvidence(db, input).version, snapshot.version);
  assert.equal(validate(db, snapshot).ok, false);
});
test('旧版、欠落・不正な世代はDBと保存結果が一致しても拒否', () => {
  for (const value of [undefined, null, -1, 0.1, '0', Number.MAX_SAFE_INTEGER + 1]) {
    const { db } = fixture();
    const snapshot = collectChatEvidence(db, input);
    if (value === undefined) delete snapshot.selectionRevision;
    else snapshot.selectionRevision = value;
    assert.equal(validate(db, snapshot).ok, false);
    if (value === undefined) delete db.selectionRevision;
    else db.selectionRevision = value;
    const current = collectChatEvidence(db, input);
    assert.equal(current.issues[0].status, 'unchecked');
    assert.equal(validate(db, current).ok, false);
  }
});

test('収集は副作用なし。原本や無関係な資料を含めず、項目と節の行を再現する', () => {
  const { db, project } = fixture();
  project.documents.push({ id: 'OTHER', type: 'SPEC', content: '非対象' });
  project.documents[0].original = '原本';
  project.aiRules.rules.push({ id: 'other', text: '未選択' });
  const before = structuredClone(db);
  const snapshot = collectChatEvidence(db, input);
  const [spec, item, rule] = snapshot.evidence;
  assert.equal(snapshot.evidence.length, 3);
  assert.equal(spec.location, '入力 / 必須 / 3行目');
  assert.equal(spec.excerpt, '空欄は拒否');
  assert.equal(item.location, '観点表 CL-1 / 項目 IT-2');
  assert.equal(item.sourceId, item.checklistId);
  assert.equal(item.itemId, 'IT-2');
  assert.equal(rule.sourceId, 'R');
  assert.equal(rule.location, '1行目');
  assert.doesNotMatch(JSON.stringify(snapshot), /原本|未選択|非対象/);
  assert.deepEqual(collectChatEvidence(db, input), snapshot);
  assert.deepEqual(validate(db, JSON.parse(JSON.stringify(snapshot)), [spec.id]), {
    ok: true,
    issues: [],
  });
  assert.deepEqual(db, before);
});
test('生成結果に空・不明・重複・他案件・他タスクの参照があれば拒否', () => {
  const { db, project, task } = fixture();
  const snapshot = collectChatEvidence(db, input);
  const id = snapshot.evidence[0].id;
  project.tasks.push({ ...task, id: 'U' });
  const other = collectChatEvidence(db, { ...input, taskId: 'U' });
  const foreign = collectChatEvidence(
    { ...db, activeProjectId: 'B' },
    { ...input, projectId: 'B' },
  );
  for (const ids of [
    [],
    null,
    id,
    [''],
    [id, id],
    [id, 'unknown'],
    [foreign.evidence[0].id],
    [other.evidence[0].id],
  ])
    assert.equal(validate(db, snapshot, ids).ok, false);
  assert.equal(validateChatEvidence(db, {}).ok, false);
});
test('同名・同一項目IDでも別表は不可。表と項目の欠落・改変も拒否', () => {
  const { db, project, task, table } = fixture();
  project.checklists.push({ ...structuredClone(table), id: 'CL-2' });
  const ambiguous = collectChatEvidence(db, input);
  assert.equal(ambiguous.issues[0].status, 'unchecked');
  assert.equal(validate(db, ambiguous).ok, false);
  project.defaults = { checklistIds: { implementation: 'CL-1' } };
  const snapshot = collectChatEvidence(db, input);
  const item = snapshot.evidence[1];
  for (const key of ['sourceId', 'checklistId', 'itemId']) {
    const copy = structuredClone(snapshot);
    delete copy.evidence[1][key];
    assert.equal(validate(db, copy).ok, false);
    copy.evidence[1][key] = 'CL-2';
    assert.equal(validate(db, copy).ok, false);
  }
  project.plans[0].steps[0].checklistIds = { implementation: 'CL-2' };
  const updated = collectChatEvidence(db, input);
  assert.equal(updated.evidence[1].checklistId, 'CL-2');
  assert.equal(validate(db, updated, [item.id]).ok, false);
  assert.equal(validate(db, snapshot).ok, false);
  task.checklistIds = { implementation: 'CL-1' };
  assert.equal(collectChatEvidence(db, input).evidence[1].checklistId, 'CL-1');
  task.checklistIds.implementation = null;
  assert.equal(collectChatEvidence(db, input).issues[0].status, 'unset');
});
test('本文の抜粋外、規約、観点、選択の変更で生成前の版を無効化', () => {
  for (const change of [
    (p) => (p.documents[0].content += '追記'),
    (p) => (p.aiRules.rules[0].text += '追記'),
    (p) => (p.checklists[0].items[0].text += '追記'),
    (p) => (p.tasks[0].ruleIds = []),
    (p) => (p.directory = '別の作業先'),
    (p) => (p.documents[0].version = 2),
  ]) {
    const { db, project } = fixture();
    project.documents[0].content = '長'.repeat(300);
    const snapshot = collectChatEvidence(db, input);
    assert.equal(snapshot.evidence[0].excerpt.length, 240);
    change(project);
    assert.equal(validate(db, snapshot).ok, false);
  }
});
test('不足や不整合は一部の参照が実在しても拒否', () => {
  for (const [change, status] of [
    [(p) => (p.tasks[0].specIds = []), 'unset'],
    [(p) => (p.documents[0].content = '# 見出しのみ'), 'unchecked'],
    [(p) => (p.documents[0].type = 'DESIGN'), 'inconsistent'],
    [(p) => p.documents.push(p.documents[0]), 'inconsistent'],
    [(p) => (p.aiRules.rules[0].projectId = 'B'), 'inconsistent'],
    [(p) => (p.checklists[0].items = []), 'unset'],
    [(p) => p.checklists[0].items.push(p.checklists[0].items[0]), 'inconsistent'],
    [
      (p) => {
        p.tasks[0].checklistIds = { implementation: 'CL-1' };
        p.retiredChecklistIds = ['CL-1'];
      },
      'inconsistent',
    ],
    [(p) => (p.plans = []), 'inconsistent'],
  ]) {
    const { db, project } = fixture();
    change(project);
    const snapshot = collectChatEvidence(db, input);
    assert.equal(snapshot.issues[0].status, status);
    assert.equal(validate(db, snapshot).ok, false);
  }
  const { db } = fixture();
  for (const ruleIds of [[], ['R', 'R'], ['missing']])
    assert.equal(validate(db, collectChatEvidence(db, { ...input, ruleIds })).ok, false);
});
test('模擬AIが矛盾・曖昧とした根拠も両方残し、意味の判定は呼出側で扱う', () => {
  const { db, project } = fixture();
  for (const text of ['空欄も保存', '必要に応じて保存']) {
    project.aiRules.rules[0].text = text;
    const snapshot = collectChatEvidence(db, input);
    const [spec, , rule] = snapshot.evidence;
    assert.equal(spec.excerpt, '空欄は拒否');
    assert.equal(rule.excerpt, text);
    const candidate = { evidenceIds: [spec.id, rule.id], resolved: false };
    assert.equal(validate(db, snapshot, candidate.evidenceIds).ok, true);
    assert.equal(candidate.resolved, false);
  }
});
