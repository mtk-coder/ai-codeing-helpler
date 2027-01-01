import { posix } from 'node:path';
import { git, gitHead } from '../../integrations/git.mjs';

// インデックス上の参照候補を抽出する。検索語はパスと関数名から取り、シェルを経由しない。
export function impact(c, targets) {
  if (!Array.isArray(targets) || !targets.length || targets.length > 25)
    throw new Error('対象は1〜25件です。');
  const tracked = new Set(git(c.root, ['ls-files', '-z']).split('\0').filter(Boolean));
  const direct = targets.map(({ file, symbols = [], newFile = false }) => {
    if (
      typeof file !== 'string' ||
      (newFile === true
        ? tracked.has(file) ||
          /[\\:\0]/.test(file) ||
          file.split('/').some((s) => !s || s === '.' || s === '..')
        : !tracked.has(file)) ||
      /[\r\n]/.test(file) ||
      !Array.isArray(symbols) ||
      symbols.length > 25 ||
      symbols.some((name) => typeof name !== 'string' || !/^[$\w]{1,100}$/.test(name))
    )
      throw new Error('追跡ファイルと関数名を確認してください。');
    return newFile === true ? { file, symbols, newFile: true } : { file, symbols };
  });
  const paths = new Set(direct.map((t) => t.file));
  const edges = [],
    features = new Set(),
    documents = new Set(),
    tests = new Set();
  let truncated = false;
  for (const { file, symbols, newFile } of direct) {
    const terms = [posix.parse(file).name, ...symbols].filter(Boolean);
    let result;
    try {
      result = gitHead(
        c.root,
        ['grep', '--cached', '-I', '-n', '-z', '-F', ...terms.flatMap((s) => ['-e', s]), '--'],
        512 * 1024,
      );
    } catch (error) {
      if (error.cause?.status !== 1) throw error;
      // 逆参照がなくても対象自身の依存と呼出を調べる。
      result = { text: '', truncated: false };
    }
    truncated ||= result.truncated;
    for (const line of result.text.split('\n')) {
      const [path, n, source] = line.split('\0');
      if (!source || paths.has(path)) continue;
      if (edges.length >= 300) {
        truncated = true;
        break;
      }
      const kind = /(?:^|\/)(?:tests?|__tests__)(?:\/|$)|\.(?:test|spec)\./i.test(path)
        ? tests
        : /\.(?:md|mmd|puml|rst|adoc|drawio)$/i.test(path)
          ? documents
          : features;
      kind.add(path);
      edges.push({
        from: path,
        to: file,
        line: Number(n),
        reference: terms.find((t) => source.includes(t)),
      });
    }
    if (newFile) continue;
    const content = gitHead(c.root, ['show', ':' + file], 256 * 1024);
    truncated ||= content.truncated;
    for (const [i, line] of content.text.split('\n').entries()) {
      for (const m of line.matchAll(
        /(?:from\s*|import\s*|require\s*\(\s*)['"]([^'"]+)['"]|([\w$]+)\s*\(/g,
      )) {
        if (edges.length >= 300) {
          truncated = true;
          break;
        }
        if (
          m[2] &&
          (['if', 'while', 'for', 'switch', 'catch', 'function'].includes(m[2]) ||
            /\bfunction\s*$/.test(line.slice(0, m.index)))
        )
          continue;
        edges.push({
          from: file,
          to: m[1] || m[2],
          line: i + 1,
          reference: m[1] ? '依存' : '呼出候補',
        });
      }
    }
  }
  const reasons = ['直接変更 ' + paths.size + ' ファイル', '関連機能候補 ' + features.size + ' 件'];
  if (!tests.size) reasons.push('再実行候補のテストが見つかりません');
  if (truncated) reasons.push('解析上限のため結果は一部です');
  return {
    direct,
    edges,
    features: [...features],
    documents: [...documents],
    tests: [...tests],
    truncated,
    risk:
      truncated || features.size >= 3 || paths.size >= 5
        ? '高'
        : features.size || !tests.size
          ? '中'
          : '低',
    reasons,
  };
}

// 範囲を選ばない依頼では個別の影響を推定せず、未評価と明示する。
// 採用した案の対象を impact で調べ、送信確認と変更案に表示する。
export function wholeImpact() {
  return {
    scope: 'all',
    direct: [],
    edges: [],
    features: [],
    documents: [],
    tests: [],
    truncated: false,
    risk: '未評価',
    reasons: ['すべてのファイルが対象。影響は採用する案ごとに確認'],
  };
}
