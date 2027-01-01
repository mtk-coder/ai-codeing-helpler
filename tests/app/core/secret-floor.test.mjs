import test from 'node:test';
import assert from 'node:assert/strict';
import { referring, suspicious } from '../../../app/core/secret-floor.mjs';
import { inspectSecrets, reviewCautions } from '../../../app/core/secret-text.mjs';
import { checkPublic, checkText } from '../../../app/integrations/claude.mjs';
import { contexts, neighbors, randomInputs, reviewed } from '../../helpers/secret-random.mjs';

const refused = (check, text) => {
  try {
    check(text, '');
    return false;
  } catch {
    return true;
  }
};
// 語だけで停止していた以前の検査で止まり、今回は確認も出ない入力。
const leaked = (text) =>
  refused(checkPublic, text) && !refused(checkText, text) && !inspectSecrets(text).cautions.length;

test('数字・大小の混在・記号を含む文字列は、形から参照と分かるものだけを除く', () => {
  const familiar = (word) => /^(?:read|write|api|sessions|src|user|password)$/i.test(word);
  for (const run of [
    'src/auth2/token.ts',
    './a1/b2',
    '../lib/x9',
    'C:\\work\\a1.txt',
    'https://example.test/v2/a1',
    '^1.4.6',
    '2026-12-31',
    'RFC-6749',
    'HS256',
    '10.0.0.1',
    '10.0.0.1:8080',
    '12/31',
    '9:00-18:00',
    '401/403',
    '8-12',
    '100~200',
    '1.25',
    'v10.2.13',
    '/api/v1/sessions',
    'read/write',
    'actions/checkout@v6',
    '15min',
  ])
    assert.ok(!suspicious(run, familiar) && referring(run, familiar), run);
  for (const run of [
    'Kx7v/Q2mZ',
    '4821-3377-9910',
    '482-133-907',
    '482-133',
    '482/133/907',
    '482.133.907',
    '23-94-35-27',
    '407-301',
    'release-2024',
    'P@ss',
    'Abc.123',
    'Summer2024',
    'KxVqMz',
    '+Kx7v=',
    '/KmTfsj/NROi',
    'TCK__ruf',
    '#A9BD10!',
    '!Qaz2wsx',
  ])
    assert.ok(suspicious(run, familiar), run);
});

test('乱数の値は、以前の検査で停止していれば確認なしに通過しない', () => {
  const found = [];
  let total = 0;
  for (const seed of [1, 20270101])
    for (const input of randomInputs(seed, 8)) {
      total++;
      if (leaked(input.text)) found.push(input);
    }
  // 語の隣の行、文の途中、単独の行、レビュー担当の文脈。
  for (const seed of [1, 20270101])
    for (const [templates, count] of [
      [reviewed, 4],
      [neighbors, 30],
    ])
      for (const input of randomInputs(seed, count, templates)) {
        total++;
        // 文書の既知の制約にある形（値だけの行の先頭の記号、メールアドレス、name=値）。
        const known =
          templates === neighbors && /^[.#@]|^[^@]+@[\w.-]+\.[A-Za-z]+$|^[a-z]+=[A-Za-z]+$/;
        if (!(known && known.test(input.value)) && leaked(input.text)) found.push(input);
      }
  assert.ok(total > 35000, String(total));
  // 失敗時は、種、値の種類、文脈、入力の全文を表示する。
  assert.deepEqual(found, []);
});

test('レビューの値と文脈の組で残る通過は、製品名と版の形と URL の数字だけになる', () => {
  const values = [
    'Kx7vQ2mZ',
    'Summer2024',
    'Welcome1',
    'spring-2024',
    'release-2024',
    'Kx7v/Q2mZ',
    'aB3/dE5/gH7',
    '48213377',
    '4821',
    '482133',
    'Kx7vQ',
    '$Pa55w',
    'P@ss' + 'w0rd',
    'P@ss',
    'Tokyo#1',
    'a1b2',
    'web-01',
    'abc-1234',
    'test.2024',
    '1q2w3e',
    '12ab',
    'admin123',
    'admin1',
    'ABCD-1234-EFGH',
    '2024-0482',
    '+Kx7v=',
    'kx7v_q2',
    'Python2024',
    'Chrome2024',
    'node-4821',
    'v2-4821',
    'Abc.123',
    'r00t',
    'l3tm31n',
    'hunter' + '2',
    'qwerty123!',
    '!Qaz2wsx',
    '日本2024',
    '4821-3377-9910',
  ];
  // 文書の既知の制約にある形。
  const product = /^(?:Python2024|Chrome2024|node-4821|v2-4821)$/;
  const found = [];
  for (const [context, template] of Object.entries(contexts))
    for (const value of values)
      if (
        leaked(template.replace('‖', () => value)) &&
        !product.test(value) &&
        !(context === 'url path' && /^\d+$/.test(value))
      )
        found.push([context, value]);
  assert.deepEqual(found, []);
});

test('隣の行の数字でも、見出しや形から別物と分かるものと、ファイル名は確認を求めない', () => {
  for (const text of [
    'パスワードの再設定を受け付ける。\n窓口の電話番号は 03-123-456 です。',
    'トークンの期限を直す。\n受付は 9:00-18:00、対応は 2026-12-31 まで。',
    'トークンの検証を直す。\n対象の版は 10.2.13、応答は 401/403 とする。',
    'ファイル　memo.txt\nパスワードの再設定機能を実装する',
  ]) {
    const { stop, cautions } = inspectSecrets(text);
    assert.ok(!stop, text);
    assert.deepEqual(cautions, [], text);
  }
  const [caution] = inspectSecrets(
    '管理者パスワードの件です。\n検証環境では Kx7v/' + 'Q2mZ を使ってください。',
  ).cautions;
  assert.deepEqual([caution.line, caution.value], [2, 'Kx7v/' + 'Q2mZ']);
});

test('1つの語に続くすべての候補を伏せ、それぞれの行を示す', () => {
  for (const [text, lines, masked] of [
    ['user,password\na,4821\nb,5930\nc,7712', [2, 3, 4], 'user,password\na,●●●●\nb,●●●●\nc,●●●●'],
    ['暗証番号は本番が 4821、検証が 5930 です', [1], '暗証番号は本番が ●●●●、検証が ●●●● です'],
    ['暗証番号は ４８２１ です', [1], '暗証番号は ●●●● です'],
    ['Password for admin: horse[batt#le', [1], 'Password for admin: ●●●●'],
    [
      'トークン一覧\r\n- 本番 ４８２１\r\n- 検証 5930',
      [2, 3],
      'トークン一覧\r\n- 本番 ●●●●\r\n- 検証 ●●●●',
    ],
    [
      '{"note":"password for admin: \\"horsebat\\""}',
      [1],
      '{"note":"password for admin: \\"●●●●\\""}',
    ],
  ]) {
    const review = reviewCautions([['依頼文', text]]);
    assert.deepEqual(
      review.rows.map((row) => row.line),
      lines,
      text,
    );
    assert.equal(review.hidden({ text }).text, masked);
    // ファイルの本文は JSON の文字列として送信する。
    const content = JSON.stringify([{ text }]);
    assert.deepEqual(JSON.parse(review.hidden({ content }).content), [{ text: masked }]);
  }
});
