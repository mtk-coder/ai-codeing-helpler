import { MAX_PATCH } from '../../core/patch.mjs';

export const checks = Object.freeze({
  permission: '更新・削除や権限変更の前に、対象に対する操作権限を確認しているか',
  secretLog: 'ログに認証情報や秘密値を出力していないか',
});

const mutation =
  /\b(?:delete|remove|update|save|write|grant|revoke|setRole|changeRole|destroy|unlink|chmod|create)[\w$]*\s*\(/i;
const logCall = /\b(?:console|logger|log)\s*\.\s*(?:log|trace|debug|info|warn|error|fatal)\s*\(/iy;
const sensitive =
  /password|passwd|secret|token|api[-_]?key|authorization|cookie|bearer\s+|private[-_]?key|credentials?/i;

// 同じブロック内で字句の状態を引き継ぎ、引数の範囲だけを検査する。
function hasSensitiveLog(line, state) {
  let start = 0;
  let flagged = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (state.comment) {
      if (line.startsWith('*/', i)) {
        state.comment = false;
        start = i + 2;
        i++;
      }
      continue;
    }
    if (state.quote) {
      if (ch === '\\') i++;
      else if (ch === state.quote) state.quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      state.quote = ch;
    } else if (line.startsWith('//', i) || line.startsWith('/*', i)) {
      if (state.depth && sensitive.test(line.slice(start, i))) flagged = true;
      if (line[i + 1] === '/') return flagged;
      state.comment = true;
      i++;
    } else if (!state.depth) {
      logCall.lastIndex = i;
      if (logCall.test(line)) {
        state.depth = 1;
        start = logCall.lastIndex;
        i = start - 1;
      }
    } else if (ch === '(') {
      state.depth++;
    } else if (ch === ')') {
      state.depth--;
      if (!state.depth && sensitive.test(line.slice(start, i))) flagged = true;
    }
  }
  return flagged || (state.depth > 0 && !state.comment && sensitive.test(line.slice(start)));
}

function validateBlock({ path, startLine, code }) {
  if (
    typeof path !== 'string' ||
    path.length > 512 ||
    !/^[\p{L}\p{N}_./ -]+$/u.test(path) ||
    path.split('/').some((part) => !part.trim() || part === '.' || part === '..') ||
    !Number.isSafeInteger(startLine) ||
    startLine < 1 ||
    startLine > 1e9 ||
    typeof code !== 'string' ||
    !code.trim()
  ) {
    throw new Error('対象の相対パス、開始行、コードを確認してください。');
  }
}

// 権限の有無は断定せず、操作ごとに人が確認する位置を返す。
export function inspectBlocks(blocks, items) {
  if (!Array.isArray(blocks) || !blocks.length || blocks.length > 1000)
    throw new Error('変更後のコードブロックを指定してください。');
  let bytes = 0;
  const findings = [];
  for (const block of blocks) {
    validateBlock(block ?? {});
    const { path, startLine, code } = block;
    bytes += Buffer.byteLength(code);
    if (bytes > MAX_PATCH) throw new Error('コードを 512 KiB 以下に分割してください。');
    const state = { depth: 0, quote: null, comment: false };
    for (const [offset, line] of code.split(/\r\n?|\n/).entries()) {
      const location = { path, line: startLine + offset };
      if (items.includes('permission') && !/^\s*\/\//.test(line) && mutation.test(line)) {
        findings.push({
          ...location,
          item: 'permission',
          reason:
            'データや権限を変更する操作です。実行者が対象を変更できるか、実行前の認可処理を確認してください。',
        });
      }
      if (items.includes('secretLog') && hasSensitiveLog(line, state)) {
        findings.push({
          ...location,
          item: 'secretLog',
          reason:
            'ログ引数に認証情報を示す語があります。秘密値が記録される可能性を確認してください。',
        });
      }
      if (findings.length > 1000) throw new Error('指摘候補が多いため対象を分割してください。');
    }
  }
  return findings;
}
