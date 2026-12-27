import { readFileSync } from 'node:fs';

// CLI で指定されたファイルを読む。指定漏れやパスの間違いは、原因が分かるメッセージにして返す。
export function readInput(path,label) {
  if(!path)throw new Error(label+'のファイルを指定してください。');
  try {return readFileSync(path);}
  catch(e) {
    const reason={ENOENT:'が見つかりません',EISDIR:'にフォルダが指定されています'}[e.code]??'を読み取れません（'+e.code+'）';
    throw new Error(label+'のファイル'+reason+': '+path,{cause:e});
  }
}
