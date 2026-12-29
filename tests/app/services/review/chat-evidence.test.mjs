import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chatFixture } from '../../../helpers/chat-evidence.mjs';
import { digest } from '../../../../app/core/patch.mjs';

test('RESULT-CHAT- はマーカー欠落・候補機能未導入でも旧結果に戻さない', async (t) => {
  const { project, propose, approve, tools, state } = await chatFixture(t);
  const result = project.aiResults[0];
  delete result.evidenceRequired;
  await assert.rejects(propose(), /候補/);
  result.evidenceRequired = true;
  const verify = tools.assertChatCandidateCurrent;
  delete tools.assertChatCandidateCurrent;
  await assert.rejects(propose(), /候補/);
  tools.assertChatCandidateCurrent = verify;
  const change = await propose();
  const before = state();
  delete result.evidenceRequired;
  await assert.rejects(approve(change), /候補/);
  result.evidenceRequired = true;
  delete tools.assertChatCandidateCurrent;
  await assert.rejects(approve(change), /候補/);
  assert.deepEqual(state(), before);
});

test('直接取込でも不明な根拠、別項目、曖昧な対応、矛盾を拒否する', async (t) => {
  const { candidate, propose, project, state, tools } = await chatFixture(t);
  const before = state();
  const original = structuredClone(candidate);
  for (const mutate of [
    (c) => (c.blocks[0].path = 'other'),
    (c) => (c.blocks[0].reason = '違う理由'),
    (c) => (c.blocks[0].hunkIndex = 1),
    (c) => c.blocks.pop(),
    (c) => (c.blocks[1].tests = []),
    (c) => (c.blocks[1].beforeFlow.edges[1].label = ''),
    (c) => c.blocks[0].evidenceIds.push(digest('spec')),
    (c) => c.blocks[1].evidenceIds.pop(),
    (c) => (c.snapshot.evidence[1].sourceId = 'other'),
    (c) => delete c.snapshot.evidence[1].itemId,
    (c) => c.snapshot.issues.push({ status: 'unchecked' }),
    (c) => c.snapshot.issues.push({ status: 'inconsistent' }),
    (c) => (c.snapshot.ruleIds = []),
    (c) => delete c.snapshot.selectionRevision,
    (c) => (c.snapshot.selectionRevision = -1),
    (c) => (c.snapshot.selectionRevision = 1),
    (c) => {
      const item = c.snapshot.evidence[1];
      c.snapshot.evidence.push({
        ...item,
        id: digest('other'),
        sourceId: 'CL-2',
        checklistId: 'CL-2',
      });
      item.itemId = 'other';
      c.blocks.forEach((b) => b.evidenceIds.push(digest('other')));
    },
  ]) {
    mutate(candidate);
    // 候補担当が成功を返しても対応を独立に検査する。
    tools.validateChatEvidence = () => ({ ok: true, issues: [] });
    await assert.rejects(propose(), /候補/);
    Object.assign(candidate, structuredClone(original));
  }
  delete tools.validateChatEvidence;
  await assert.rejects(propose(), /候補/);
  assert.equal(project.records.length, 1);
  assert.deepEqual(state(), before);
});

test('正常な連続承認で行番号とIDを再計算し、資料改訂・候補変更・履歴不一致は直接APIでも拒否', async (t) => {
  const { candidate, project, propose, approve, state, api, from, to } = await chatFixture(t);
  const [head] = state();
  const change = await propose();
  const partial = await approve(change);
  assert.deepEqual(state().slice(0, 3), [head, 'first\n' + from, 'first\n' + from]);
  assert.notEqual(partial.blocks[0].id, change.blocks[1].id);
  assert.equal(partial.blocks[0].chat.hunkIndex, 1);
  assert.deepEqual(partial.approvals[0].pendingBlockIds, [change.blocks[1].id]);
  const before = state();
  const doc = project.documents[0],
    old = doc.content;
  doc.content = '改訂';
  await assert.rejects(approve(partial), /候補/);
  assert.ok((await api('/api/implementation')).changes[0].blockedReason);
  doc.content = old;
  candidate.candidateId = 'different';
  await assert.rejects(approve(partial), /候補/);
  candidate.candidateId = 'candidate';
  project.records[1].approvals[0].digest = 'other';
  await assert.rejects(approve(partial), /候補/);
  project.records[1].approvals[0].digest = change.digest;
  assert.deepEqual(state(), before);
  const final = await approve(partial);
  assert.equal(final.approvals.length, 2);
  assert.deepEqual(state().slice(0, 3), [head, to, to]);
  for (const response of [change, partial, final, (await api('/api/implementation')).changes])
    assert.doesNotMatch(JSON.stringify(response), /selectionRevision/);
});

test('A→B→A は旧取込・残承認を拒否し、選び直した新候補のみ許可する', async (t) => {
  const { db, project, candidate, propose, approve, state, collect, api } = await chatFixture(t);
  function switchBack() {
    db.activeProjectId = 'B';
    db.selectionRevision++;
    db.activeProjectId = project.id;
    db.selectionRevision++;
  }
  switchBack();
  await assert.rejects(propose(), /候補/);
  candidate.snapshot = collect();
  candidate.candidateId = 'new';
  project.aiResults[0].candidateId = 'new';
  const partial = await approve(await propose());
  const before = state();
  switchBack();
  await assert.rejects(
    approve(partial, { selectionRevision: 2, evidenceRequired: false }),
    /候補|作業対象/,
  );
  const view = await api('/api/implementation');
  assert.equal(view.changes[0].approvals.length, 1);
  assert.ok(view.changes[0].blockedReason);
  assert.doesNotMatch(JSON.stringify(view.changes), /selectionRevision/);
  assert.deepEqual(state(), before);
});
