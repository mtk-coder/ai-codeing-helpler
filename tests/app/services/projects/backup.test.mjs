import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { findSecrets, restoreGuide, restoreSteps } from '../../../../app/services/projects/backup.mjs';
import { createId } from '../../../../app/core/trace.mjs';
import { digest } from '../../../../app/core/patch.mjs';
import { textVersion } from '../../../../app/core/version.mjs';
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

test('アプリが発行した ID は数えず、本文に書かれた本物の鍵は見落とさない', () => {
  const key = 'sk-' + 'abcd1234efgh';
  for (let i = 0; i < 50; i++) {
    const id = createId('TASK');
    const removed = createId('TASK');
    const used = (memo) => ({
      projects: [
        project({
          records: [{ id, title: '一覧' }],
          retiredIds: [removed],
          links: [{ fromId: createId('PLAN'), toId: id }],
          tasks: [{ id, dependsOn: [removed], memo }],
        }),
      ],
    });
    const count = (memo) => {
      const { rows } = findSecrets(used(memo), []);
      assert.ok(rows.every((row) => row.area === 'タスク'));
      return rows.length;
    };
    assert.equal(count('関連は ' + id + ' と ' + removed + '。'), 0);
    for (const memo of [
      key,
      id + ' ' + key,
      id + '\npassword: hunter2X9z',
      'password: ' + id + ' hunter2X9z',
      // 発行していない ID の形や、ID に続けて書いた値は、鍵の候補のまま示す。
      createId('TASK'),
      id + 'hunter2X9z',
      'my' + id,
      id.toLowerCase(),
    ])
      assert.equal(count(memo), 1, memo.replace(/[\da-f-]{20,}/gi, '…'));
  }
  // ID の欄にあっても、発行した形でない値は外さない。
  const odd = findSecrets({ projects: [project({ tasks: [{ id: key, memo: key }] })] }, []);
  assert.equal(odd.rows[0].likely, 2);
  const id = createId('TASK');
  const attached = (text) =>
    findSecrets({ projects: [project({ tasks: [{ id }] })] }, [
      { project: '案件A', name: 'a.md', read: () => Buffer.from(text) },
    ]).rows.length;
  assert.equal(attached('対象 ' + id), 0);
  assert.equal(attached('対象 ' + id + '\n' + key), 1);
});

test('非機能要件に書いた値も、種類の名前を付けて知らせる', () => {
  const nonfunctional = {
    revision: '00000000-0000-4000-8000-000000000000',
    items: { security: { decision: 'set', target: 'password: hunter2X9z', reason: '' } },
  };
  assert.deepEqual(findSecrets({ projects: [project({ nonfunctional })] }, []).rows, [
    { project: '案件A', area: '非機能要件', likely: 1, possible: 0 },
  ]);
});

test('仕様書との確認の記録は、照合値を鍵と数えず、値が混じれば種類の名前を付けて知らせる', () => {
  const design = createId('DESIGN');
  const rows = (version) => {
    const specs = { [createId('SPEC')]: { version, confirmedAt: '2027-01-02T03:04:05.000Z' } };
    const designChecks = { [design]: { projectId: 'P', specs } };
    return findSecrets({ projects: [project({ designChecks })] }, []).rows;
  };
  for (let i = 0; i < 50; i++) assert.deepEqual(rows(digest('本文' + i)), []);
  assert.deepEqual(rows('password: hunter2X9z'), [
    { project: '案件A', area: '仕様書との確認', likely: 1, possible: 0 },
  ]);
});

test('ハッシュ値や普通の説明は知らせず、時間切れは一部だけと示す', () => {
  const db = {
    projects: [project({ documents: [{ content: '保存する。', digest: 'a1'.repeat(32) }] })],
  };
  assert.deepEqual(findSecrets(db, []), { rows: [], more: 0, unread: 0, complete: true });
  let time = 0;
  const clock = () => (time += 5000);
  assert.equal(findSecrets(db, [], { clock }).complete, false);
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
  assert.match(restoreGuide, /案件が0件.*起動できない.*手順3からやり直す/);
});

test('2段目の記録も、種類の名前を付けて知らせる', () => {
  for (const [key, area] of [
    ['requirements', '要件'],
    ['requirementLinks', '要件の対応'],
    ['baselines', '基準の版'],
    ['phaseDecisions', '工程の判定'],
    ['changeRequests', '変更要求'],
    ['decisions', '決定事項'],
    ['outline', '目的・範囲'],
  ])
    assert.deepEqual(
      findSecrets({ projects: [project({ [key]: [{ text: 'password: hunter2X9z' }] })] }, []).rows,
      [{ project: '案件A', area, likely: 1, possible: 0 }],
    );
});

test('資料の過去の版に残る値も知らせ、今の本文と同じ版は二重に数えない', () => {
  const value = 'password: hunter2X9z';
  const row = (item, body, more) => ({
    project: 'P',
    item,
    title: '受付',
    name: null,
    digest: textVersion(body ?? ''),
    body,
    ...more,
  });
  const db = {
    projects: [project({ documents: [{ id: 'SPEC-1', title: '受付', content: value + '  \n' }] })],
  };
  const check = (versions, options) => findSecrets(db, [], { versions, ...options });
  assert.deepEqual(check([row('SPEC-1', value), row('SPEC-1', null), row('SPEC-2', '保存する')]), {
    rows: [{ project: '案件A', area: '仕様書・設計書など', likely: 1, possible: 0 }],
    more: 0,
    unread: 0,
    complete: true,
  });
  const found = check([
    row('SPEC-1', '前の本文\n' + value),
    row('SPEC-2', '別の資料\n' + value),
    // 名前を直した後も、前の版には古い名前が残る。同じ名前は1回だけ数える。
    row('SPEC-1', value, { title: value }),
    row('SPEC-1', '保存する', { title: value }),
    row('SPEC-3', '保存する', { name: 'ghp_' + 'a1B2'.repeat(9) }),
  ]);
  assert.deepEqual(
    found.rows.find((r) => r.area === '資料の過去の版'),
    { project: '案件A', area: '資料の過去の版', likely: 4, possible: 0 },
  );
  // 時間切れなら、残りの版を読まない。
  let read = 0;
  function* many() {
    for (;;) yield row('SPEC-2', '本文' + read++);
  }
  let time = 0;
  assert.equal(check(many(), { clock: () => (time += 100) }).complete, false);
  assert.ok(read < 40);
});

test('長い過去の版は分けて調べ、途中で時間を区切り、分け目にある値も見落とさない', () => {
  const inspect = (body, options) =>
    findSecrets({ projects: [project({})] }, [], {
      versions: [{ project: 'P', item: 'SPEC-1', title: '', name: null, digest: '', body }],
      ...options,
    });
  // 1件の長い版の途中でも、時間が来たら止める。
  let time = 0;
  const clock = () => (time += 500);
  assert.equal(inspect('保存する。\n'.repeat(40000), { clock }).complete, false);
  // 改行のある本文と、1行が長い本文。
  for (const filler of ['保存する。\n', '保存する。'])
    for (let at = 16200; at < 16420; at += 7) {
      const text = filler.repeat(4000);
      const body = text.slice(0, at) + '\npassword:\nhunter2X9z\n' + text.slice(at);
      const { rows, complete } = inspect(body);
      assert.deepEqual([rows[0]?.likely, complete], [1, true], at + filler);
    }
  // 何か所にあっても、1つの版は1件と数える。ID を途中で切って鍵と間違えない。
  assert.equal(inspect('password: hunter2X9z\n保存する。\n'.repeat(3000)).rows[0].likely, 1);
  const id = createId('TASK');
  const tasks = { projects: [project({ tasks: [{ id }] })] };
  const body = ('対象は' + id + '。').repeat(3000);
  const versions = [{ project: 'P', item: 'SPEC-1', title: '', name: null, digest: '', body }];
  assert.deepEqual(findSecrets(tasks, [], { versions }).rows, []);
});
