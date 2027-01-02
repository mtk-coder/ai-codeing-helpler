import { createHash } from 'node:crypto';

export const MAX_PATCH = 512 * 1024;

export function digest(value) {return createHash('sha256').update(value).digest('hex');}

export function normalizePatch(raw) {
  if(raw.length>MAX_PATCH)throw new Error('パッチは 512 KiB 以下に分割してください。');
  let text;
  try {text=new TextDecoder('utf-8',{fatal:true}).decode(raw);}
  catch(e) {throw new Error('パッチが UTF-8 ではありません。git diff --output=<ファイル> で出力してください。',{cause:e});}
  // Git のヘッダーは常に LF。ヘッダーまで CRLF なら保存時に全体が変換されたとみなして戻す。
  // 本文だけの CRLF は対象ファイル自体の改行なので、そのまま残す。
  const p=/^diff --git .*\r\n/m.test(text)?text.replace(/\r\n/g,'\n'):text;
  if(!/^diff --git /m.test(p)||!/^@@ -/m.test(p)||p.includes('\0')||/^(?:GIT binary patch|Binary files .* differ|(?:new file |deleted file |old |new )mode (?:120000|160000)|index .* (?:120000|160000)$)/m.test(p)) {
    throw new Error('Git 形式のテキストパッチのみ対応します。バイナリ、シンボリックリンク、サブモジュールは対象外です。');
  }
  return p;
}

// 承認の操作が変更案に書く欄を除く。適用後のファイルの照合値、承認を止めた理由、直前の試験結果は、
// 差分・対象・説明・検証条件ではない。結果の照合に含めると、承認を進めるだけで結果が古くなる。
export function withoutApprovalMarks(change) {
  const content = { ...change };
  for (const key of ['expectedTargets', 'blockedReason', 'lastTest']) delete content[key];
  return content;
}
