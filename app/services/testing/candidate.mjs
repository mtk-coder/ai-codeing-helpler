import { evaluate } from './cases.mjs';
import { checkPublic } from '../../integrations/claude.mjs';
import { javascript, scalar } from './javascript.mjs';
import { numericLanguages, Unsupported } from './arithmetic.mjs';

const languages = { javascript, ...numericLanguages };
function supported(condition) {
  if (!condition) throw new Error('言語・引数・期待値などの試験定義を確認してください。');
}
export function languageFor({ path, language }) {
  const file = path.split('/').at(-1).toLowerCase();
  // .d.ts のほか、モジュール形式と任意拡張子向けの宣言（例 .d.css.ts）も除外する。
  if (file.includes('.d.') && /\.[cm]?ts$/.test(file))
    throw new Unsupported(
      'TypeScript の宣言ファイルは動作試験の対象外です。実装ファイルを指定してください。',
    );
  const ext = file.split('.').at(-1);
  const inferred = new Map([
    ['py', 'python'],
    ['ts', 'typescript'],
    ['js', 'javascript'],
    ['mjs', 'javascript'],
  ]).get(ext);
  supported(inferred || !file.includes('.') || ext === 'txt');
  const key = language === undefined ? (inferred ?? 'javascript') : language;
  supported(
    typeof key === 'string' && Object.hasOwn(languages, key) && (!inferred || inferred === key),
  );
  return languages[key];
}
function value(v) {
  return scalar(v) || (Array.isArray(v) && v.length <= 64 && v.every(scalar));
}
// input の配列は常に1引数。args だけを位置引数として展開する。
function argumentsOf(test) {
  return Object.hasOwn(test, 'args') ? test.args : [test.input];
}
export function validateTest(test) {
  supported(test && typeof test === 'object' && !Array.isArray(test));
  const keys = [
    'expected',
    'exportName',
    'path',
    'taskId',
    Object.hasOwn(test, 'args') ? 'args' : 'input',
  ];
  if (Object.hasOwn(test, 'language')) keys.push('language');
  supported(
    keys.length === Object.keys(test).length && keys.every((key) => Object.hasOwn(test, key)),
  );
  supported(typeof test.exportName === 'string' && /^[a-zA-Z_$][\w$]{0,63}$/.test(test.exportName));
  supported(
    typeof test.path === 'string' && test.path.length <= 256 && typeof test.taskId === 'string',
  );
  languageFor(test);
  const args = argumentsOf(test);
  supported(Array.isArray(args) && args.length <= 16 && args.every(value) && value(test.expected));
  for (const item of [test.path, test.exportName, ...args, test.expected].flat())
    if (typeof item === 'string') checkPublic(item);
}
function run(test, files) {
  try {
    validateTest(test);
  } catch (error) {
    return [
      'skipped',
      error instanceof Unsupported
        ? error.message
        : '定義が無効です。動作試験の許可を設定し直してください。',
    ];
  }
  const source = files?.get(test.path);
  if (typeof source !== 'string') return ['skipped', '候補内に許可された対象がありません。'];
  let actual;
  try {
    const { arity, execute } = languageFor(test).compile(
      source,
      test.exportName,
      Object.hasOwn(test, 'args'),
    );
    const args = argumentsOf(test);
    if (arity !== args.length) return ['skipped', '引数の個数が関数宣言と一致しません。'];
    actual = execute(args);
  } catch (error) {
    return [
      'skipped',
      error instanceof Unsupported
        ? error.message
        : '関数名・構文・型・サイズが安全な実行範囲外です。',
    ];
  }
  if (!value(actual)) return ['failed', '戻り値が検査できる値の範囲外です。'];
  if (Array.isArray(actual) !== Array.isArray(test.expected)) return ['failed', '出力型の相違'];
  const result = evaluate(test, actual);
  return [
    result.status,
    result.status === 'passed' ? '期待値と一致' : result.cause + '。' + result.suggestion,
  ];
}
export function runCandidateTests(tests, files) {
  const results = tests.map((test) => run(test, files));
  const status =
    !results.length || results.some(([s]) => s === 'skipped')
      ? 'skipped'
      : results.some(([s]) => s === 'failed')
        ? 'failed'
        : 'passed';
  const labels = { passed: '合格', failed: '失敗', skipped: '未実施' };
  const details = results.map(
    ([s, reason], i) => 'テスト ' + (i + 1) + '　' + labels[s] + '　' + reason,
  );
  if (!details.length) details.push('未実施　許可された動作試験がありません。');
  return { name: 'run_tests', status, details };
}
