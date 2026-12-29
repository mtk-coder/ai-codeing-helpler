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
