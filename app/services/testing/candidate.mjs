import { createRequire } from 'node:module';
import { evaluate } from './cases.mjs';
import { checkPublic } from '../../integrations/claude.mjs';

const require = createRequire(import.meta.url);
function supported(condition) {
  if (!condition) throw new Error('未対応の試験条件です。');
}
function scalar(value) {
  return (
    value === null ||
    typeof value === 'boolean' ||
    (Number.isFinite(value) && !Object.is(value, -0)) ||
    (typeof value === 'string' && value.isWellFormed() && value.length <= 512)
  );
}
export function validateTest(test) {
  supported(test && Object.keys(test).sort().join(',') === 'expected,exportName,input,path,taskId');
  supported(typeof test.exportName === 'string' && /^[a-zA-Z_$][\w$]{0,63}$/.test(test.exportName));
  supported(
    typeof test.path === 'string' && test.path.length <= 256 && typeof test.taskId === 'string',
  );
  supported(scalar(test.input) && scalar(test.expected));
  for (const value of [test.path, test.exportName, test.input, test.expected])
    if (typeof value === 'string') checkPublic(value);
}

// 候補を import / eval しない。構文木全体を先に検証し、ホストの名前やプロパティを
// 解決する仕組みを持たない小さな式評価器で、指定した入力に対する動作を調べる。
const binary = new Map([
  ['+', (x, y) => x + y],
  ['-', (x, y) => x - y],
  ['*', (x, y) => x * y],
  ['/', (x, y) => x / y],
  ['%', (x, y) => x % y],
  ['===', (x, y) => x === y],
  ['!==', (x, y) => x !== y],
  ['<', (x, y) => x < y],
  ['<=', (x, y) => x <= y],
  ['>', (x, y) => x > y],
  ['>=', (x, y) => x >= y],
]);
function compile(source, name, Parser) {
  supported(Buffer.byteLength(source) <= 8192);
  class Restricted extends Parser {
    readRegexp() {
      supported(false);
    }
  }
  const { body } = Restricted.parse(source, { ecmaVersion: 2022, sourceType: 'module' });
  supported(body.length === 1 && body[0].type === 'ExportNamedDeclaration');
  const fn = body[0].declaration;
  supported(
    fn?.type === 'FunctionDeclaration' && !fn.async && !fn.generator && fn.id.name === name,
  );
  supported(fn.params.length === 1 && fn.params[0].type === 'Identifier');
  const param = fn.params[0].name;
  let budget = 256;
  function expression(node, depth = 0) {
    supported(node && --budget >= 0 && depth <= 32);
    const child = (n) => expression(n, depth + 1);
    switch (node.type) {
      case 'Literal':
        supported(scalar(node.value) && !node.regex && !node.bigint);
        return () => node.value;
      case 'Identifier':
        supported(node.name === param);
        return (input) => input;
      case 'UnaryExpression': {
        const arg = child(node.argument);
        if (node.operator === '!') return (input) => !arg(input);
        if (node.operator === '-') return (input) => -arg(input);
        if (node.operator === '+') return (input) => +arg(input);
        break;
      }
      case 'BinaryExpression': {
        const op = binary.get(node.operator);
        supported(op);
        const left = child(node.left),
          right = child(node.right);
        return (input) => op(left(input), right(input));
      }
      case 'LogicalExpression': {
        const left = child(node.left),
          right = child(node.right);
        if (node.operator === '&&') return (input) => left(input) && right(input);
        if (node.operator === '||') return (input) => left(input) || right(input);
        if (node.operator === '??') return (input) => left(input) ?? right(input);
        break;
      }
      case 'ConditionalExpression': {
        const test = child(node.test),
          yes = child(node.consequent),
          no = child(node.alternate);
        return (input) => (test(input) ? yes(input) : no(input));
      }
    }
    supported(false);
  }
  const statements = fn.body.body;
  const last = statements.at(-1);
  supported(last?.type === 'ReturnStatement');
  const fallback = expression(last.argument);
  const guards = statements.slice(0, -1).map((s) => {
    supported(s.type === 'IfStatement' && !s.alternate && s.consequent.type === 'ReturnStatement');
    return { test: expression(s.test), result: expression(s.consequent.argument) };
  });
  return (input) => {
    for (const guard of guards) if (guard.test(input)) return guard.result(input);
    return fallback(input);
  };
}

function run(test, files) {
  try {
    validateTest(test);
  } catch {
    return ['skipped', '定義が無効です。動作試験の許可を設定し直してください。'];
  }
  const source = files?.get(test.path);
  if (typeof source !== 'string') return ['skipped', '候補内に許可された対象がありません。'];
  let Parser;
  // 対象案件の依存や NODE_PATH から検査器を補完しない。
  try {
    ({ Parser } = require('../../../node_modules/acorn'));
    supported(Parser);
  } catch {
    return ['skipped', '構文解析環境がありません。依存パッケージを確認してください。'];
  }
  let execute;
  try {
    execute = compile(source, test.exportName, Parser);
  } catch {
    return ['skipped', '関数名・構文・サイズが安全な実行範囲外です。'];
  }
  const actual = execute(test.input);
  if (!scalar(actual)) return ['failed', '戻り値が有限数・真偽値・短い文字列・null の範囲外です。'];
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
