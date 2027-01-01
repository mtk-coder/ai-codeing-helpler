import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { answer as edit } from '../helpers/ai-provider.mjs';
import { answer, clear } from '../helpers/chat-candidates.mjs';
import { git } from '../helpers/review.mjs';
import { updateProjects } from '../../app/storage/projects.mjs';
import { chat, content, generated, propose, start } from '../helpers/implementation-context.mjs';

test('資料付きの実装依頼は選んだ本文だけを両段階で送り、資料の改訂後は取り込めない', async (t) => {
  const app = await start(t);
  await app.impact({ targets: [{ file: 'note.txt' }] });
  const { choices } = await app.ok('/api/ai-rules/instructions?tracked');
  assert.deepEqual(
    choices.find((row) => row.id === 'CHECKLIST-a'),
    { id: 'CHECKLIST-a', kind: '観点表', title: '実装観点（実装）' },
  );
  const extra = {
    targetPaths: ['note.txt'],
    sourceIds: ['TASK-a', 'SPEC-a', 'DESIGN-z', 'CHECKLIST-a', 'RULE-a'],
    attachedPaths: ['local.txt'],
  };
  const compared = await app.send(extra, clear);
  const generation = await app.send(
    { ...extra, comparisonId: compared.comparisonId, candidateId: 'C1' },
    answer(edit.patch, ['変更']),
  );
  for (const { shown } of [compared, generation]) {
    for (const text of [
      'タスク　編集\n見出しの作業',
      '仕様書　仕様\n見出しを短くする',
      '設計書　別設計\n別の設計本文',
      '観点表　実装観点（実装）\n範囲を確認する',
      '規約　規約\n短くする',
      'ファイル　local.txt\nother',
    ])
      assert.ok(content(shown).includes(text), text);
    // 参考ファイルは変更許可に含めず、選択していない資料や原本も加えない。
    assert.match(content(shown), /許可（指定ファイル以外は禁止） \["note\.txt"\]/);
    assert.doesNotMatch(JSON.stringify(shown.payload), /原本を送信しない|次の作業|hidden/);
  }
  assert.equal(generation.status, 'success');
  const history = await app.ok('/api/ai-rules/instructions?taskId=TASK-a');
  assert.deepEqual(history.results.at(-1).materials.slice(-2), ['規約「規約」', 'local.txt']);
  assert.ok(
    app.project().links.some((l) => l.relation === 'references' && l.toId === 'DESIGN-z'),
  );

  for (const bad of [
    { sourceIds: ['check_phase_gate:PROJECT-a'] },
    { sourceIds: ['suggest_next_task:TASK-a'] },
    { sourceIds: ['SPEC-a', 'SPEC-a'] },
    { sourceIds: ['SPEC-missing'] },
    { attachedPaths: ['config.txt'] },
    { attachedPaths: ['.env'] },
    { attachedPaths: ['../outside.txt'] },
  ]) {
    const refused = await app.call(chat, {
      ...app.body({ ...extra, ...bad }),
      action: 'preview',
    });
    assert.equal(refused.status, 409, JSON.stringify(bad));
  }
  // 通常の AI 指示は添付と許可の項目を無視せず拒否する。
  for (const field of [{ sourceIds: [] }, { allowNewFiles: true }, { targetScope: 'all' }]) {
    const direct = app.body({ targetPaths: ['note.txt'] });
    delete direct.chatStage;
    const refused = await app.call('/api/ai-rules/instructions', {
      ...direct,
      ...field,
      action: 'preview',
    });
    assert.equal(refused.status, 409);
  }
  assert.equal((await app.call(chat, app.body(extra), false)).status, 403);
  assert.equal(app.sent.length, 2);

  // タスクと関連しない添付設計の改訂も、同じ依頼の版として照合する。
  updateProjects(app.c, (db) => {
    db.projects[0].documents.find((d) => d.id === 'DESIGN-z').content = '改訂した設計';
  });
  assert.equal((await app.take(generation.resultId)).status, 409);
  updateProjects(app.c, (db) => {
    db.projects[0].documents.find((d) => d.id === 'DESIGN-z').content = '別の設計本文';
  });
  assert.equal((await app.take(generation.resultId)).status, 200);
});

test('影響範囲が未選択なら保護対象を除く全ファイル、選択時はその範囲だけを対象にする', async (t) => {
  const app = await start(t, (root) => {
    writeFileSync(join(root, 'untracked.txt'), 'outside git');
    writeFileSync(join(root, '.gitignore'), 'untracked.txt\n');
    git(root, 'add', '.gitignore');
  });
  const whole = { targetScope: 'all' };
  const visible = ['blocked.txt', 'local.txt', 'note.txt'];
  const missing = await app.call(chat, { ...app.body(whole), action: 'preview' });
  assert.equal(missing.status, 409);
  const analysis = await app.impact({ scope: 'all' });
  assert.deepEqual([analysis.scope, analysis.direct], ['all', []]);
  // 版が同じなら記録を使い回し、確認だけで既存の提案を失効させない。
  assert.equal((await app.impact({ scope: 'all' })).id, analysis.id);
  const conflicting = { ...app.ids, scope: 'all', targets: [{ file: 'note.txt' }] };
  assert.equal((await app.call('/api/implementation/impact', conflicting)).status, 409);
  for (const bad of [
    { ...whole, targetPaths: ['note.txt'] },
    { targetPaths: ['note.txt'] },
    { targetScope: 'any' },
    { targetPaths: [] },
  ]) {
    const draft = app.body(bad);
    const first = await app.call(chat, { ...draft, action: 'preview' });
    assert.equal(first.status, 409, JSON.stringify(bad));
  }

  const compared = await app.send(whole, propose('local.txt'));
  const { shown } = compared;
  assert.deepEqual(shown.targetPaths, visible);
  // 機密を疑う名前は件数だけを利用者に示す。AI には除外した名前も本文も送らない。
  assert.deepEqual(shown.coverage, {
    total: 3,
    included: 3,
    omitted: [],
    excluded: 4,
    excludedPaths: ['binary.txt', 'config.txt'],
  });
  assert.ok(content(shown).includes(JSON.stringify(visible)));
  assert.doesNotMatch(
    JSON.stringify(shown.payload),
    /config\.txt|\.env|binary\.txt|gitignore|untracked|outside git|password/,
  );
  const history = await app.ok('/api/ai-rules/instructions?taskId=TASK-a');
  assert.deepEqual(
    [history.results[0].targetPaths, history.results[0].targetCount],
    [[], 3],
  );
  const patch =
    'diff --git a/local.txt b/local.txt\n--- a/local.txt\n+++ b/local.txt\n@@ -1 +1 @@\n-other\n\\ No newline at end of file\n+changed\n';
  const result = await app.send(
    { ...whole, comparisonId: compared.comparisonId, candidateId: 'C1' },
    generated(['local.txt', patch]),
  );
  assert.equal(result.checksPassed, true);
  assert.deepEqual(result.shown.targetPaths, ['local.txt']);
  assert.deepEqual(result.shown.impact.direct, [{ file: 'local.txt', symbols: [] }]);
  assert.doesNotMatch(content(result.shown), /initial|excluded/);
  const proposal = await app.take(result.resultId);
  assert.equal(proposal.status, 200, JSON.stringify(proposal.body));
  assert.deepEqual(proposal.body.impact.direct, [{ file: 'local.txt', symbols: [] }]);
  const applied = await app.approve(proposal.body, [proposal.body.blocks[0].id]);
  assert.equal(applied.body.status, 'applied', JSON.stringify(applied.body));
  assert.equal(readFileSync(join(app.root, 'local.txt'), 'utf8'), 'changed\n');

  // 保護対象を AI が案に含めても、許可の有無にかかわらず拒否する。
  assert.notEqual((await app.impact({ scope: 'all' })).id, analysis.id);
  for (const allowNewFiles of [false, true]) {
    const denied = await app.send(
      { ...whole, allowNewFiles, request: '保護対象 ' + allowNewFiles },
      propose('config.txt'),
    );
    assert.equal(denied.status, 'invalid');
  }
  // 範囲を選ぶと、全ファイルの指定は使えず選択外の案も拒否する。
  await app.impact({ targets: [{ file: 'note.txt' }] });
  const stale = await app.call(chat, { ...app.body(whole), action: 'preview' });
  assert.equal(stale.status, 409);
  const limited = await app.send(
    { targetPaths: ['note.txt'], request: '範囲内だけ' },
    propose('local.txt'),
  );
  assert.deepEqual(limited.shown.targetPaths, ['note.txt']);
  assert.equal(limited.shown.coverage, undefined);
  assert.deepEqual([limited.status, limited.failure], ['invalid', 'scope']);
});

test('送信上限を超える本文は省略を明示し、一覧だけで超える場合は送信しない', async (t) => {
  const app = await start(t, (root) => {
    for (const name of ['large-a.txt', 'large-b.txt'])
      writeFileSync(join(root, name), (name + ' line.\n').repeat(4000));
    git(root, 'add', 'large-a.txt', 'large-b.txt');
  });
  await app.impact({ scope: 'all' });
  const [, plain] = await app.review({ targetScope: 'all', request: 'large-b.txt を直す' });
  assert.deepEqual(plain.coverage.omitted, ['large-a.txt']);
  assert.equal(plain.coverage.included, 4);
  assert.match(content(plain), /送信量の上限で本文を省略/);
  assert.ok(content(plain).includes('"large-a.txt"'));
  assert.ok(content(plain).includes('large-b.txt line.'));
  assert.ok(!content(plain).includes('large-a.txt line.'));
  assert.ok(Buffer.byteLength(JSON.stringify(plain.payload)) <= 128 * 1024);
  const [, chosen] = await app.review({
    targetScope: 'all',
    request: '依頼',
    attachedPaths: ['large-a.txt'],
  });
  assert.deepEqual(chosen.coverage.omitted, ['large-b.txt']);
  // 添付した本文は黙って落とさない。
  const both = app.body({ targetScope: 'all', attachedPaths: ['large-a.txt', 'large-b.txt'] });
  const { previewId } = await app.ok(chat, { ...both, action: 'preview' });
  const refused = await app.call(chat, { ...both, previewId, action: 'providerPreview' });
  assert.equal(refused.status, 409);
  assert.match(refused.body.error, /添付したファイルが送信上限/);

  const names = Array.from({ length: 900 }, (_, i) => 'x'.repeat(40) + '.' + 'y'.repeat(40) + '.' + 'z'.repeat(40) + '.' + 'w'.repeat(30) + '.' + i + '.txt');
  for (const name of names) writeFileSync(join(app.root, name), 'a');
  git(app.root, 'add', '.');
  await app.impact({ scope: 'all' });
  const huge = app.body({ targetScope: 'all' });
  const draft = await app.ok(chat, { ...huge, action: 'preview' });
  const over = await app.call(chat, {
    ...huge,
    previewId: draft.previewId,
    action: 'providerPreview',
  });
  assert.equal(over.status, 409);
  assert.match(over.body.error, /一覧と資料だけで送信上限.*影響範囲のファイルを選ぶ/);
  assert.equal(app.sent.length, 0);
});
