import MarkdownIt from 'markdown-it';
import { posix } from 'node:path';
import { files, read, fail, isKnown } from './files.mjs';

const markdown = new MarkdownIt();
const ids = new Map();
const refs = [];
const idPattern = /^(?:SPEC|DESIGN|FLOW|SEQ|CLASS|PLAN|TASK|CHANGE|REVIEW|SEC|TEST)-\d+$/;
function define(id, path) {
  if (!idPattern.test(id)) return;
  if (ids.has(id)) fail(path, 'ID の重複 ' + id + ' / ' + ids.get(id));
  else ids.set(id, path);
}
for (const path of files) {
  if (!/^(README\.md|(?:docs|example)\/.*\.md)$/.test(path)) continue;
  const tokens = markdown.parse(read(path), {});
  for (const [i, token] of tokens.entries()) {
    if (token.type === 'fence') {
      const lines = read(path).split(/\r?\n/);
      if (!lines[token.map[1] - 1].trim().startsWith(token.markup))
        fail(path, 'コードブロックの閉じ忘れ');
      if (token.info.trim() === 'mermaid') {
        for (const m of token.content.matchAll(/\["([A-Z]+-\d+)\s/g)) define(m[1], path);
      }
    }
    if (token.type !== 'inline') continue;
    if (tokens[i - 1]?.type === 'heading_open') define(token.content.split(/\s+/)[0], path);
    for (const item of token.children) {
      if (item.type === 'code_inline' && idPattern.test(item.content))
        refs.push([item.content, path]);
      const target = item.attrGet('href') ?? item.attrGet('src');
      if (!target || /^(?:[a-z]+:|\/\/|#)/i.test(target)) continue;
      const local = decodeURIComponent(target.split(/[?#]/)[0]);
      const resolved = posix.join(posix.dirname(path), local);
      if (!isKnown(resolved)) fail(path, 'リンク先がありません ' + local);
    }
  }
}
for (const [id, path] of refs) if (!ids.has(id)) fail(path, '未定義の ID ' + id);
console.log('文書のリンクと ID を確認', ids.size, '件の定義、', refs.length, '件の参照');
