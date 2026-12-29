import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, writeFileSync } from 'node:fs';
import { fixture, reply, answer as patch } from '../helpers/ai-provider.mjs';
import { clear, problem, attachSpec, answer } from '../helpers/chat-candidates.mjs';
import { readProjects, updateProjects } from '../../app/storage/projects.mjs';
import { handle } from '../../app/server/ai-rules.mjs';
import { getAiResult, assertChatCandidateCurrent } from '../../app/core/ai-results.mjs';

function prepare(t) {
  const { c, input, file } = fixture(t);
  const old = process.env.ANTHROPIC_API_KEY;
  process.env.ANTHROPIC_API_KEY = 'synthetic-chat-only';
  t.after(() => {
    if (old === undefined) delete process.env.ANTHROPIC_API_KEY;
    else process.env.ANTHROPIC_API_KEY = old;
  });
  updateProjects(c, (db) => {
    db.selectionRevision ??= 0;
    const p = db.projects[0];
    attachSpec(p);
    p.checklists = [
      { id: 'CHECKLIST-a', purpose: 'implementation', items: [{ id: 'ITEM-a', text: '範囲' }] },
    ];
  });
  const calls = [];
  const post = (
    body,
    respond = () => {
      throw new Error('unexpected send');
    },
  ) =>
    handle(
      { c, url: new URL('http://localhost/api/ai-rules/instructions'), method: 'POST', body },
      undefined,
      undefined,
      async (_, options) => {
        calls.push(JSON.parse(options.body));
        return reply(await respond());
      },
    );
  const preview = (request, choice = {}, ai = 'Claude', connection) => {
    const draft = { ...input, ai, request };
    const { previewId } = post({ ...draft, action: 'preview' });
    const body = {
      ...draft,
      previewId,
      targetPaths: ['note.txt'],
      action: 'providerPreview',
      chatStage: choice.comparisonId ? 'generate' : 'compare',
      ...choice,
    };
    const result = connection
      ? handle(
          { c, url: new URL('http://localhost/api/ai-rules/instructions'), method: 'POST', body },
          undefined,
          undefined,
          undefined,
          connection,
        )
      : post(body);
    assert.doesNotMatch(
      JSON.stringify(result),
      /selectionRevision|snapshot|原本を送信しない|synthetic-chat-only/,
    );
    return { ...body, action: 'send', approved: true, confirmation: result.confirmation };
  };
  const switchBack = () => {
    for (const id of ['PROJECT-b', 'PROJECT-a'])
      updateProjects(c, (db) => {
        db.activeProjectId = id;
        db.selectionRevision++;
      });
  };
  return { post, preview, c, file, calls, switchBack };
}

const available = existsSync(
  new URL('../../app/services/consistency/chat-evidence.mjs', import.meta.url),
);
test('根拠収集がない構成はプレビュー前に停止する', { skip: available }, (t) => {
  const { preview, calls } = prepare(t);
  assert.throws(() => preview('短くする'), /未導入/);
  assert.equal(calls.length, 0);
});

test(
  '矛盾・曖昧・不足・旧世代・遅延応答は差分化できず、再照合後だけ生成できる',
  { skip: !available },
  async (t) => {
    const { post, preview, c, calls, switchBack } = prepare(t);
    for (const status of ['conflict', 'ambiguous', 'insufficient']) {
      const compared = await post(preview(status), () => problem(status));
      assert.equal(compared.comparison.status, status);
      assert.throws(() =>
        preview(status, { comparisonId: compared.comparisonId, candidateId: 'C1' }),
      );
    }
    const stale = preview('旧確認');
    switchBack();
    assert.throws(() => post(stale));
    const delayed = await post(preview('応答待ち'), () => {
      switchBack();
      return clear;
    });
    assert.equal(delayed.status, 'invalid');
    const request = '表示を変更';
    const first = await post(preview(request), () => clear);
    const choice = { comparisonId: first.comparisonId, candidateId: 'C1' };
    const staleChoice = preview(request, choice);
    assert.throws(() => post({ ...staleChoice, candidateId: 'C2' }));
    assert.throws(() => preview('別の依頼', choice));
    switchBack();
    assert.throws(() => post(staleChoice));
    assert.throws(() => preview(request, choice));
    const current = await post(preview(request), () => clear);
    assert.doesNotMatch(JSON.stringify(current), /selectionRevision|snapshot|原本を送信しない/);
    const generation = preview(request, { ...choice, comparisonId: current.comparisonId });
    const result = await post(generation, () => answer(patch.patch, ['変更理由']));
    assert.equal(result.status, 'success');
    assert.equal(calls.length, 7);
    assert.doesNotMatch(
      JSON.stringify(calls),
      /selectionRevision|snapshot|原本を送信しない|synthetic-chat-only/,
    );
    assert.doesNotMatch(JSON.stringify(calls.at(-1)), /別案の表現/);
    const ids = { projectId: 'PROJECT-a', resultId: result.resultId };
    const db = readProjects(c);
    const match = assertChatCandidateCurrent(db, ids);
    assert.equal(match.candidateId, 'C1');
    assert.equal(match.snapshot.evidence[1].itemId, 'ITEM-a');
    assert.equal(match.snapshot.evidence[1].checklistId, 'CHECKLIST-a');
    for (const mutate of [
      (p) => delete p.aiResults.at(-1).evidenceRequired,
      (p) => (p.aiResults.at(-1).candidateId = 'C2'),
      (p) => (p.aiResults.at(-1).chatBlocks[0].reason = '別の理由'),
      (p) => (p.aiResults.at(-2).comparison.status = 'ambiguous'),
      (p) => (p.documents[0].content = '改訂'),
      (p) => (p.checklists[0].id = '同一項目の別表'),
      (p) => delete p.aiResults.at(-2).snapshot.selectionRevision,
    ]) {
      const copy = structuredClone(db);
      mutate(copy.projects[0]);
      assert.throws(() => assertChatCandidateCurrent(copy, ids));
    }
    const p = structuredClone(db.projects[0]);
    delete p.aiResults.at(-1).evidenceRequired;
    assert.throws(() => getAiResult(p, result.resultId));
    switchBack();
    assert.throws(() => assertChatCandidateCurrent(readProjects(c), ids));
  },
);

test(
  'Codexでも明示照合の範囲を確認し、根拠・対象ファイルの改訂で生成を拒否する',
  { skip: !available },
  async (t) => {
    const { post, preview, c, file, calls } = prepare(t);
    const fake = { ticket: () => 'mock', ready: true };
    preview('照合のみ', {}, 'Codex', fake);
    const { comparisonId } = await post(preview('編集'), () => clear);
    const generate = () => preview('編集', { comparisonId, candidateId: 'C1' });
    const confirmed = generate();
    updateProjects(c, (db) => {
      db.projects[0].documents[0].content = '別の仕様';
    });
    assert.throws(() => post(confirmed));
    assert.throws(generate);
    updateProjects(c, (db) => {
      db.projects[0].documents[0].content = '見出しを短くする';
    });
    writeFileSync(file, 'changed');
    assert.throws(() => post(confirmed));
    assert.throws(generate);
    assert.equal(calls.length, 1);
  },
);
