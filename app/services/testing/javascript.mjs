import { createRequire } from 'node:module';
import { Unsupported } from './arithmetic.mjs';

function parser() {
  try {
    return createRequire(import.meta.url)('../../../node_modules/acorn').Parser;
  } catch {
    throw new Unsupported('構文解析環境がありません。依存パッケージを確認してください。');
  }
}
function supported(condition) {
  if (!condition) throw new Error('未対応の試験条件です。');
}
export function scalar(value) {
  return (
    value === null ||
    typeof value === 'boolean' ||
    (Number.isFinite(value) && !Object.is(value, -0)) ||
    (typeof value === 'string' && value.isWellFormed() && value.length <= 512)
  );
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
function compile(source, name, strict = false) {
  const Parser = parser();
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
  supported(fn.params.length <= 16 && fn.params.every((p) => p.type === 'Identifier'));
  const params = fn.params.map((p) => p.name);
  let budget = 256;
  function expression(node, depth = 0) {
    supported(node && --budget >= 0 && depth <= 32);
    const child = (n) => expression(n, depth + 1);
    switch (node.type) {
      case 'Literal':
        supported(scalar(node.value) && !node.regex && !node.bigint);
        return () => node.value;
      case 'Identifier': {
        const index = params.indexOf(node.name);
        supported(index >= 0);
        return (args) => args[index];
      }
      case 'MemberExpression': {
        supported(node.object.type === 'Identifier' && !node.optional);
        const value = child(node.object);
        const length = !node.computed && node.property.name === 'length';
        const index = node.property.value;
        supported(
          length ||
            (node.computed &&
              node.property.type === 'Literal' &&
              Number.isSafeInteger(index) &&
              index >= 0),
        );
        return (args) => {
          const array = value(args);
          if (!Array.isArray(array) || (!length && index >= array.length))
            throw new Unsupported('配列の型または添字が対象外です。');
          return length ? array.length : array[index];
        };
      }
      case 'UnaryExpression': {
        const arg = child(node.argument);
        if (node.operator === '!') return (input) => !arg(input);
        if (node.operator === '-' || node.operator === '+')
          return (input) => {
            const number = arg(input);
            supported(!Array.isArray(number) && (!strict || typeof number === 'number'));
            return node.operator === '-' ? -number : +number;
          };
        break;
      }
      case 'BinaryExpression': {
        const op = binary.get(node.operator);
        supported(op);
        const left = child(node.left),
          right = child(node.right);
        return (input) => {
          const a = left(input),
            b = right(input);
          supported(!Array.isArray(a) && !Array.isArray(b));
          if (strict && !['===', '!=='].includes(node.operator)) {
            const numbers = typeof a === 'number' && typeof b === 'number';
            const strings =
              typeof a === 'string' &&
              typeof b === 'string' &&
              ['+', '<', '<=', '>', '>='].includes(node.operator);
            if (!numbers && !strings) throw new Unsupported('演算の引数型が一致しません。');
          }
          return op(a, b);
        };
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
  return {
    arity: params.length,
    execute(input) {
      for (const guard of guards) if (guard.test(input)) return guard.result(input);
      return fallback(input);
    },
  };
}

// 関数の自己申告だけでは許可しない。宣言・波括弧・本文外の全文を前後で固定する。
function outsideBody(source, name) {
  const Parser = parser();
  const { body } = Parser.parse(source, { ecmaVersion: 2024, sourceType: 'module' });
  const matches = body
    .map((node) => node.declaration ?? node)
    .filter((node) => node.type === 'FunctionDeclaration' && node.id?.name === name);
  supported(matches.length === 1);
  const block = matches[0].body;
  const stack = [block];
  while (stack.length) {
    const node = stack.pop();
    supported(!/Function|Class/.test(node.type));
    for (const value of Object.values(node)) {
      if (value && typeof value === 'object') stack.push(value);
    }
  }
  return [source.slice(0, block.start + 1), source.slice(block.end - 1)];
}

export const javascript = { compile, outside: outsideBody };
