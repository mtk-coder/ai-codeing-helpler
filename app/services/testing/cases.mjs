import { isDeepStrictEqual } from 'node:util';

// 単独で再利用できる ES モジュール。文字列を式として解釈させない。
export function testSource({ input, expected }) {
  const data = JSON.stringify(JSON.stringify({ input, expected }));
  return [
    "import assert from 'node:assert/strict';",
    'export default async function verify(implementation) {',
    '  const {input, expected} = JSON.parse(' + data + ');',
    '  const actual = await implementation(input);',
    '  assert.deepStrictEqual(actual, expected);',
    '  return actual;',
    '}',
    '',
  ].join('\n');
}

function jsonValue(value) {
  const serialized = JSON.stringify(value);
  if (serialized === undefined || !isDeepStrictEqual(value, JSON.parse(serialized))) {
    throw new Error('入力・期待値・実測値は保存可能な JSON 値で指定してください。');
  }
  return JSON.parse(serialized);
}

function required(value) {
  if (typeof value !== 'string' || !value.trim())
    throw new Error('設計条件と観点を指定してください。');
  return value.trim();
}

function list(values) {
  if (!Array.isArray(values) || !values.length) throw new Error('空の一覧は指定できません。');
  return values;
}

// 設計資料の各シナリオを、指定した観点とテスト種別に展開する。
export function generateCases(scenarios, items) {
  const points = new Map(list(items).map((item) => [required(item.id), required(item.text)]));
  if (points.size !== items.length) throw new Error('観点 ID が重複しています。');
  return list(scenarios).flatMap((scenario) => {
    const { title, precondition, input, steps, expected, itemId, kinds } = scenario;
    const point = points.get(itemId);
    if (!point) throw new Error('選択した表に観点がありません。');
    if (new Set(list(kinds)).size !== kinds.length) throw new Error('種別が重複しています。');
    return kinds.map((kind) => {
      if (!['unit', 'integration', 'regression'].includes(kind))
        throw new Error('テスト種別が不正です。');
      return {
        kind,
        itemId,
        point,
        title: required(title),
        precondition: required(precondition),
        input: jsonValue(input),
        steps: [...list(steps).map(required), point + ' を確認する'],
        expected: jsonValue(expected),
        status: 'pending',
        runs: [],
      };
    });
  });
}

function difference(expected, actual, path = []) {
  if (isDeepStrictEqual(expected, actual)) return [];
  if (
    expected &&
    actual &&
    typeof expected === 'object' &&
    typeof actual === 'object' &&
    Array.isArray(expected) === Array.isArray(actual)
  ) {
    return [...new Set([...Object.keys(expected), ...Object.keys(actual)])].flatMap((key) =>
      difference(
        Object.hasOwn(expected, key) ? expected[key] : undefined,
        Object.hasOwn(actual, key) ? actual[key] : undefined,
        [...path, key],
      ),
    );
  }
  return [
    {
      path,
      ...(expected === undefined ? { unexpected: true } : { expected }),
      ...(actual === undefined ? { missing: true } : { actual }),
    },
  ];
}

export function evaluate(testCase, actual) {
  const value = jsonValue(actual);
  const diff = difference(testCase.expected, value);
  if (!diff.length) return { status: 'passed', actual: value, diff };
  const first = diff[0];
  const type = (v) => (v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v);
  let cause = '条件分岐または計算結果の相違';
  let suggestion = '入力値と境界条件を確認し、該当する分岐を修正してください。';
  if (first.missing || first.unexpected) {
    cause = '出力項目の過不足';
    suggestion = '出力の組み立て処理を設計の項目一覧と照合してください。';
  } else if (type(first.expected) !== type(first.actual)) {
    cause = '出力型の相違';
    suggestion = '戻り値の型と変換処理を確認してください。';
  }
  return { status: 'failed', actual: value, diff, cause, suggestion };
}

// JSON データはコードに展開せず、ケースごとに実行関数を生成する。
export function buildTest(testCase, implementation) {
  if (typeof implementation !== 'function') throw new Error('テスト対象の関数が必要です。');
  const snapshot = structuredClone(testCase);
  return async () => {
    try {
      const actual = await implementation(
        structuredClone(snapshot.input),
        structuredClone(snapshot),
      );
      return evaluate(snapshot, actual);
    } catch (error) {
      return {
        status: 'failed',
        error: String(error?.message ?? error),
        expected: snapshot.expected,
        cause: '実行中の例外または保存できない戻り値',
        suggestion: '前提条件と例外の発生箇所、戻り値の形式を確認してください。',
      };
    }
  };
}
