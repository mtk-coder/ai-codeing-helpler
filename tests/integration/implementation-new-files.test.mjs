import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { answer as edit } from '../helpers/ai-provider.mjs';
import { git } from '../helpers/review.mjs';
import {
  chat,
  content,
  creation,
  generated,
  propose,
  start,
} from '../helpers/implementation-context.mjs';

const created = 'src/added.txt';

test('新規ファイルは初期状態で拒否し、許可した依頼だけ作成・部分承認できる', async (t) => {
  const app = await start(t, (root) => {
    writeFileSync(join(root, '.gitignore'), 'ignored/\n');
    git(root, 'add', '.gitignore');
  });
  await app.impact({ targets: [{ file: 'note.txt' }] });
  const base = { targetPaths: ['note.txt'] };
  // 許可がない依頼では、照合・生成のどちらの段階でも新規ファイルを受け付けない。
  const refused = await app.send(base, propose('note.txt', created));
  assert.deepEqual([refused.status, refused.failure], ['invalid', 'scope']);
  assert.match(content(refused.shown), /\["note\.txt"\]/);
  assert.doesNotMatch(JSON.stringify(refused.shown.payload), /新規ファイルの追加/);
  const plain = { ...base, request: '生成で違反' };
  const compared = await app.send(plain, propose('note.txt'));
  const smuggled = await app.send(
    { ...plain, comparisonId: compared.comparisonId, candidateId: 'C1' },
    generated(['note.txt', edit.patch], [created, creation(created)]),
  );
  assert.deepEqual([smuggled.status, smuggled.failure], ['invalid', 'scope']);
  assert.equal((await app.take(smuggled.resultId)).status, 409);
  const replaced = { ...base, request: '既存を新規として上書き' };
  const again = await app.send(replaced, propose('note.txt'));
  const overwrite = await app.send(
    { ...replaced, comparisonId: again.comparisonId, candidateId: 'C1' },
    generated(['note.txt', creation('note.txt')]),
  );
  assert.equal(overwrite.checksPassed, false);
  assert.equal((await app.take(overwrite.resultId)).status, 409);

  // 許可しても、既存・機密・隠し・除外対象のパスは作成できない。
  for (const [i, path] of [
    'config.txt',
    '.env.local',
    'ignored/a.txt',
    '../outside.txt',
  ].entries()) {
    const result = await app.send(
      { ...base, allowNewFiles: true, request: '保護の確認 ' + i },
      propose('note.txt', path),
    );
    assert.equal(result.status, 'invalid', path);
  }
  const invalid = await app.call(chat, {
    ...app.body({ ...base, allowNewFiles: 'yes' }),
    action: 'preview',
  });
  assert.equal(invalid.status, 409);

  const allowed = { ...base, allowNewFiles: true, request: '新規を許可' };
  const accepted = await app.send(allowed, propose('note.txt', created));
  assert.deepEqual(accepted.newPaths, [created]);
  assert.match(content(accepted.shown), /新規ファイルの追加を許可/);
  // 許可の有無は確認済みの照合に結び付ける。
  const changed = await app.call(chat, {
    ...app.body({
      ...allowed,
      allowNewFiles: false,
      comparisonId: accepted.comparisonId,
      candidateId: 'C1',
    }),
    action: 'preview',
  });
  assert.equal(changed.status, 409);
  const result = await app.send(
    { ...allowed, comparisonId: accepted.comparisonId, candidateId: 'C1' },
    generated(['note.txt', edit.patch], [created, creation(created)]),
  );
  assert.equal(result.checksPassed, true);
  assert.deepEqual(result.shown.newPaths, [created]);
  assert.match(content(result.shown), /新規作成するファイル \["src\/added\.txt"\]/);
  assert.equal(existsSync(join(app.root, created)), false);

  const proposal = await app.take(result.resultId);
  assert.equal(proposal.status, 200, JSON.stringify(proposal.body));
  assert.deepEqual(proposal.body.newPaths, [created]);
  const [first, second] = proposal.body.blocks;
  assert.equal(second.range, 'ファイル全体');
  const partial = await app.approve(proposal.body, [first.id]);
  assert.equal(partial.status, 200, JSON.stringify(partial.body));
  assert.equal(readFileSync(join(app.root, 'note.txt'), 'utf8'), 'updated\n');
  assert.equal(existsSync(join(app.root, created)), false);
  // 承認の直前に別の操作で作られたファイルは上書きしない。
  mkdirSync(join(app.root, 'src'));
  writeFileSync(join(app.root, created), 'someone else\n');
  const [pending] = partial.body.blocks;
  assert.equal((await app.approve(partial.body, [pending.id])).status, 409);
  assert.equal(readFileSync(join(app.root, created), 'utf8'), 'someone else\n');
  unlinkSync(join(app.root, created));
  const done = await app.approve(partial.body, [pending.id]);
  assert.equal(done.status, 200, JSON.stringify(done.body));
  assert.equal(done.body.status, 'applied');
  assert.equal(readFileSync(join(app.root, created), 'utf8'), 'one\ntwo\n');
  assert.equal(git(app.root, 'show', ':' + created), 'one\ntwo\n');
});
