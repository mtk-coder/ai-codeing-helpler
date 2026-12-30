// 診断は定数だけに限定し、候補のソースやテストデータを外部に返さない。
export class Unsupported extends Error {}
function requireSyntax(ok, message) {
  if (!ok) throw new Unsupported(message ?? '未対応の関数宣言・式・構文です。');
}

const pythonKeywords = new Set(
  'False None True and as assert async await break class continue def del elif else except finally for from global if import in is lambda nonlocal not or pass raise return try while with yield __debug__'.split(
    ' ',
  ),
);
const tsKeywords = new Set(
  'arguments eval await break case catch class const continue debugger default delete do else enum export extends false finally for function if implements import in instanceof interface let new null package private protected public return static super switch this throw true try typeof var void while with yield'.split(
    ' ',
  ),
);

// 戻り値の式だけが可変範囲。宣言を丸ごと保持し、型や引数の変更を認めない。
function signature(source, name, pattern, parameter, reserved) {
  requireSyntax(Buffer.byteLength(source) <= 8192, '対象は8 KiBまでです。');
  requireSyntax(!/[^\x20-\x7e\r\n]/.test(source) && !/\r(?!\n)/.test(source));
  const match = pattern.exec(source);
  requireSyntax(match && match[2] === name && !reserved.has(name));
  const raw = match[3].trim();
  const params =
    raw === ''
      ? []
      : raw.split(',').map((part) => {
          const id = parameter.exec(part.trim())?.[1];
          requireSyntax(id && !reserved.has(id));
          return id;
        });
  requireSyntax(params.length <= 16 && new Set(params).size === params.length);
  return { params, outside: [match[1], match[5]], expr: match[4] };
}

function python(source, name) {
  return signature(
    source,
    name,
    /^(def +([A-Za-z_]\w*) *\(([^()\r\n]*)\) *(?:-> *int *)?: *\r?\n +return +)([^ \r\n][\s\S]*?)(\r?\n)?$/,
    /^([A-Za-z_]\w*)(?: *: *int)?$/,
    pythonKeywords,
  );
}
function typescript(source, name) {
  return signature(
    source,
    name,
    /^(export +function +([A-Za-z_$][\w$]*) *\(([^()\r\n]*)\) *(?:: *number *)?\{[ \r\n]*return +)([^ \r\n][\s\S]*?)(;?[ \r\n]*\}[ \r\n]*)$/,
    /^([A-Za-z_$][\w$]*) *: *number$/,
    tsKeywords,
  );
}

// 両言語で優先順位が同じ十進整数・引数・括弧・符号・加減乗算のみ。
// Python の暗黙の行継続は括弧内だけ。除算、剰余、暗黙変換などは推測しない。
function arithmetic(expr, params, isPython) {
  requireSyntax(!/--|\+\+|\r(?!\n)/.test(expr));
  const tokens = [];
  let depth = 0;
  for (const [token] of expr.matchAll(/\r?\n| +|[A-Za-z_$][\w$]*|\d+|./gs)) {
    if (token.startsWith(' ')) continue;
    if (token.endsWith('\n')) {
      requireSyntax(!isPython || depth > 0, 'Python の改行は式の括弧内だけに対応します。');
      continue;
    }
    if (token === '(') depth++;
    if (token === ')') depth--;
    requireSyntax(depth >= 0 && depth <= 32 && tokens.length < 256);
    tokens.push(token);
  }
  let pos = 0;
  function checked(n) {
    requireSyntax(
      isPython ? Number.isSafeInteger(n) : Number.isFinite(n),
      '数値の検査範囲を超えています。',
    );
    return isPython && n === 0 ? 0 : n;
  }
  function atom() {
    const token = tokens[pos++];
    if (token === '(') {
      const value = sum();
      requireSyntax(tokens[pos++] === ')');
      return value;
    }
    if (token === '-' || token === '+') {
      const arg = atom();
      return (args) => checked(token === '-' ? -arg(args) : arg(args));
    }
    if (/^(0|[1-9][0-9]*)$/.test(token)) {
      const value = Number(token);
      requireSyntax(Number.isSafeInteger(value));
      return () => value;
    }
    const index = params.indexOf(token);
    requireSyntax(index >= 0);
    return (args) => args[index];
  }
  function product() {
    let value = atom();
    while (tokens[pos] === '*') {
      pos++;
      const left = value,
        right = atom();
      value = (args) => checked(left(args) * right(args));
    }
    return value;
  }
  function sum() {
    let value = product();
    while (tokens[pos] === '+' || tokens[pos] === '-') {
      const op = tokens[pos++];
      const left = value,
        right = product();
      value = (args) => checked(op === '+' ? left(args) + right(args) : left(args) - right(args));
    }
    return value;
  }
  const execute = sum();
  requireSyntax(pos === tokens.length && depth === 0);
  return execute;
}

function numericLanguage(parse, integer) {
  function compile(source, name) {
    const { params, expr, outside } = parse(source, name);
    const evaluate = arithmetic(expr, params, integer);
    return {
      outside,
      arity: params.length,
      execute(args) {
        requireSyntax(
          args.every(integer ? Number.isSafeInteger : Number.isFinite),
          integer
            ? 'Python の引数は安全な整数だけです。'
            : 'TypeScript の引数は有限の number だけです。',
        );
        return evaluate(args);
      },
    };
  }
  return { compile, outside: (source, name) => compile(source, name).outside };
}
export const numericLanguages = {
  python: numericLanguage(python, true),
  typescript: numericLanguage(typescript, false),
};
