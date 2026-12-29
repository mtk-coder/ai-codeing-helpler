import { parse } from 'acorn';
import { simple } from 'acorn-walk';
import { posix } from 'node:path';
import { files, source, read, fail } from './files.mjs';

for (const file of source) {
  const tree = parse(read(file), { sourceType: 'module', ecmaVersion: 'latest' });
  const layer = file.split('/')[0];
  function check(node) {
    if (!node.source) return;
    const spec = node.source.value;
    if (typeof spec !== 'string') return;
    if (layer === 'front' && spec.startsWith('node:'))
      return fail(file, 'ブラウザから Node.js を参照しています ' + spec);
    if (!spec.startsWith('.') && !spec.startsWith('/')) return;
    const path = posix.normalize(
      ['/shared/attachments.js', '/shared/chat-approval.js'].includes(spec)
        ? 'front' + spec
        : spec.startsWith('/static/')
          ? 'front/' + spec.slice(8)
          : spec.startsWith('/')
            ? spec.slice(1)
            : posix.join(posix.dirname(file), spec),
    );
    // 承認機能を任意で読み込む画面は、部品未導入でも単独で動作する。
    if (
      layer === 'front' &&
      node.type === 'ImportExpression' &&
      spec === '/shared/chat-approval.js'
    )
      return;
    if (!path.startsWith(layer + '/')) fail(file, '層をまたぐ直接 import ' + spec);
    else if (!files.has(path)) fail(file, '参照先がありません ' + spec);
  }
  simple(tree, {
    ImportDeclaration: check,
    ImportExpression: check,
    ExportNamedDeclaration: check,
    ExportAllDeclaration: check,
  });
}
console.log('モジュール参照を確認', source.length);
