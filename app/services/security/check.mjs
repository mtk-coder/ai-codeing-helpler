import { MAX_PATCH } from '../../core/patch.mjs';

export const checks = Object.freeze({
  permission: '更新・削除や権限変更の前に、対象に対する操作権限を確認しているか',
  secretLog: 'ログに認証情報や秘密値を出力していないか',
});

const mutation =
  /\b(?:delete|remove|update|save|write|grant|revoke|setRole|changeRole|destroy|unlink|chmod|create)[\w$]*\s*\(/i;
const logCall = /\b(?:console|logger|log)\s*\.\s*(?:log|trace|debug|info|warn|error|fatal)\s*\(/i;
const sensitive =
  /password|passwd|secret|token|api[-_]?key|authorization|cookie|bearer\s+|private[-_]?key|credentials?/i;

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
    let logging = false;
    for (const [offset, line] of code.split(/\r\n?|\n/).entries()) {
      if (/^\s*\/\//.test(line)) continue;
      const location = { path, line: startLine + offset };
      if (items.includes('permission') && mutation.test(line)) {
        findings.push({
          ...location,
          item: 'permission',
          reason:
            'データや権限を変更する操作です。実行者が対象を変更できるか、実行前の認可処理を確認してください。',
        });
      }
      if (items.includes('secretLog')) {
        let flagged = false;
        for (const statement of line.split(';')) {
          const match = logCall.exec(statement);
          if (!match && !logging) continue;
          const args = match ? statement.slice(match.index + match[0].length) : statement;
          if (sensitive.test(args)) flagged = true;
          logging = !args.includes(')');
        }
        if (flagged) {
          findings.push({
            ...location,
            item: 'secretLog',
            reason:
              'ログ引数に認証情報を示す語があります。秘密値が記録される可能性を確認してください。',
          });
        }
      }
      if (findings.length > 1000) throw new Error('指摘候補が多いため対象を分割してください。');
    }
  }
  return findings;
}
