import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { findSecrets, restoreGuide, restoreSteps } from '../../../../app/services/projects/backup.mjs';
import { checkText } from '../../../../app/integrations/claude.mjs';

const project = (fields) => ({ id: 'P', name: '案件A', records: [], links: [], ...fields });

test('認証情報らしい値を案件と記録の種類ごとに数え、値は返さない', () => {
  const value = 'hunter2X9z';
  const key = 'ghp_' + 'a1B2'.repeat(9);
  const result = findSecrets(
    {
      projects: [
        project({
          documents: [{ content: '接続設定\npassword: ' + value }, { content: '保存する' }],
          tasks: [{ title: 'タスク', memo: key }],
        }),
        project({ name: '案件B' }),
      ],
    },
    [
      { project: '案件B', name: '手順.md', read: () => Buffer.from('password: ' + value) },
      {
        project: '案件B',
        name: '表.xlsx',
        read: () => assert.fail('Excel は読まない'),
      },
    ],
  );
  assert.deepEqual(result, {
    rows: [
      { project: '案件A', area: '仕様書・設計書など', likely: 1, possible: 0 },
      { project: '案件A', area: 'タスク', likely: 1, possible: 0 },
      { project: '案件B', area: '添付', likely: 1, possible: 0 },
    ],
    more: 0,
    unread: 1,
    complete: true,
  });
  assert.equal(JSON.stringify(result).includes(value), false);
});

test('送信時の検査が止める鍵の形は、控えでも知らせる', () => {
  for (const text of [
    'sk-' + 'abcd1234',
    'ghp_' + 'a1B2'.repeat(9),
    'github_pat_' + 'x1'.repeat(8),
    'AKIA' + 'ABCD1234'.repeat(2),
    'glpat-' + 'abcd1234',
    '-----BEGIN RSA PRIVATE ' + 'KEY-----\nabc',
    'https://user:' + 'pa55@example.test/',
    'eyJhbGciOiJIUzI1NiJ9' + '.eyJzdWIi.abc',
  ]) {
    assert.throws(() => checkText(text, ''), /秘密情報/);
    const { rows } = findSecrets({ projects: [project({ documents: [{ content: text }] })] }, []);
    assert.equal(rows[0]?.likely, 1, text.slice(0, 6));
  }
});

test('ハッシュ値や普通の説明は知らせず、時間切れは一部だけと示す', () => {
  const db = {
    projects: [project({ documents: [{ content: '保存する。', digest: 'a1'.repeat(32) }] })],
  };
  assert.deepEqual(findSecrets(db, []), { rows: [], more: 0, unread: 0, complete: true });
  let time = 0;
  const clock = () => (time += 5000);
  assert.equal(findSecrets(db, [], clock).complete, false);
});

test('画面・同梱の説明・文書の戻す手順が同じ', () => {
  const doc = readFileSync(
    new URL('../../../../docs/database/README.md', import.meta.url),
    'utf8',
  );
  assert.ok(restoreSteps.length >= 5);
  for (const [i, step] of restoreSteps.entries()) {
    assert.ok(doc.includes(i + 1 + '. ' + step), step);
    assert.ok(restoreGuide.includes(i + 1 + '. ' + step), step);
  }
  assert.match(restoreGuide, /案件の内容/);
});
