import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { languageFor } from '../testing/candidate.mjs';
import { join } from 'node:path';
import { absent, assertCreatable } from '../../core/new-file.mjs';
import { digest, normalizePatch } from '../../core/patch.mjs';

function requireValid(ok) {
  if (!ok) throw new Error('AI 結果の形式・差分・対象版が不正または一致しません。');
}

export function parseResponse(text) {
  requireValid(typeof text === 'string' && text.isWellFormed());
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error('AI 結果が JSON ではありません。');
  }
  requireValid(
    typeof data?.patch === 'string' &&
      data.patch.isWellFormed() &&
      Array.isArray(data.blocks) &&
      data.blocks.length &&
      Object.keys(data).length === 2 &&
      data.blocks.every(
        (b) =>
          typeof b?.reason === 'string' && b.reason.isWellFormed() && Object.keys(b).length === 1,
      ),
  );
  // JSON.parse が上書きする重複キーも拒否する。文字列内のコロンは数えない。
  let keys = 0;
  for (const token of text.matchAll(/"(?:[^"\\]|\\.)*"|:/g)) if (token[0] === ':') keys++;
  requireValid(keys === 2 + data.blocks.length);
  return { patch: normalizePatch(Buffer.from(data.patch)), blocks: data.blocks };
}

// Git が読み飛ばす前置きや余分なパッチを許さず、各 hunk を指定位置で照合する。
// 適用前の内容から次の期待値を計算し、適用後の実ファイルを基準に採用しない。
export function edited(source, section, path, creating = false) {
  const [header, ...hunks] = section.split(/(?=^@@ -)/m);
  const lines = header.split('\n');
  requireValid(lines.shift() === 'diff --git a/' + path + ' b/' + path);
  // 新規作成は許可されたパスだけに限り、通常ファイル1件の全文として照合する。
  if (creating)
    requireValid(source === '' && lines.shift() === 'new file mode 100644' && hunks.length === 1);
  if (/^index [a-f0-9]+\.\.[a-f0-9]+(?: 100(?:644|755))?$/.test(lines[0])) lines.shift();
  requireValid(
    lines.length === 3 &&
      lines[0].replace(/\t$/, '') === (creating ? '--- /dev/null' : '--- a/' + path) &&
      lines[1].replace(/\t$/, '') === '+++ b/' + path &&
      lines[2] === '' &&
      hunks.length,
  );
  const crlf = source.includes('\r\n') && !/(?<!\r)\n/.test(source) && !section.includes('\r\n');
  const before = (crlf ? source.replace(/\r\n/g, '\n') : source).match(/[^\n]*\n|[^\n]+$/g) ?? [];
  const output = [];
  let cursor = 0;
  for (const hunk of hunks) {
    const [title, ...body] = hunk.split('\n');
    const match = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(?: .*)?$/.exec(title);
    requireValid(match && body.pop() === '');
    const [, a, b = '1', c, d = '1'] = match;
    const start = Number(a) - (Number(b) ? 1 : 0);
    requireValid(start >= cursor && start <= before.length);
    while (cursor < start) output.push(before[cursor++]);
    const out = output.length;
    requireValid(out === Number(c) - (Number(d) ? 1 : 0));
    let changed = false;
    for (let i = 0; i < body.length; i++) {
      const line = body[i];
      requireValid(/^[ +-]/.test(line));
      const missing = body[i + 1] === '\\ No newline at end of file';
      if (missing) i++;
      const value = line.slice(1) + (missing ? '' : '\n');
      if (line[0] !== '+') requireValid(before[cursor++] === value);
      if (line[0] !== '-') output.push(value);
      if (line[0] !== ' ') changed = true;
    }
    requireValid(changed && cursor === start + Number(b) && output.length === out + Number(d));
  }
  const result = output.join('') + before.slice(cursor).join('');
  return crlf ? result.replace(/\n/g, '\r\n') : result;
}

export function checkFunction(before, after, names, path = '', tests = []) {
  requireValid(names.length && names.every((name) => name === names[0]));
  if (names[0] === 'ファイル全体') return;
  try {
    const relevant = tests.filter((test) => test.path === path);
    requireValid(relevant.every((test) => test.exportName === names[0]));
    const { outside: outsideBody } = languageFor({ path, language: relevant[0]?.language });
    const original = outsideBody(before, names[0]);
    requireValid(outsideBody(after, names[0]).every((s, i) => s === original[i]));
  } catch {
    throw new Error('指定した関数の本文だけの変更と確認できません。範囲を見直してください。');
  }
}

export function expectedTargets(
  root,
  paths,
  patch,
  files,
  expected,
  candidate,
  selected,
  tests,
  newPaths = [],
) {
  const sections = patch.split(/(?=^diff --git )/m);
  requireValid(sections.length === files.length && files.every((f) => paths.includes(f.path)));
  return paths.map((path, i) => {
    requireValid(
      typeof path === 'string' &&
        !/[\\:\0]/.test(path) &&
        path
          .split('/')
          .every((part) => part && part !== '.' && part !== '..' && part.toLowerCase() !== '.git'),
    );
    const file = join(root, path);
    if (newPaths.includes(path) && (!expected || expected[i] === absent)) {
      assertCreatable(root, [path]);
      const index = files.findIndex((f) => f.path === path);
      if (index < 0) return absent;
      const next = edited('', sections[index], path, true);
      candidate?.set(path, next);
      return digest(next);
    }
    requireValid(realpathSync.native(file) === file && lstatSync(file).isFile());
    const raw = readFileSync(file);
    if (expected)
      requireValid(
        expected[i] === digest(raw) ||
          // core.autocrlf が作業ツリーを CRLF で書いた場合も、作成済みの同じ内容として扱う。
          (newPaths.includes(path) &&
            expected[i] === digest(raw.toString('utf8').replaceAll('\r\n', '\n'))),
      );
    const index = files.findIndex((f) => f.path === path);
    if (index < 0 && !candidate) return digest(raw);
    const source = new TextDecoder('utf8', { fatal: true, ignoreBOM: true }).decode(raw);
    const next = index < 0 ? source : edited(source, sections[index], path);
    if (selected && index >= 0)
      checkFunction(
        source,
        next,
        selected
          .filter((b) => b.file === 'diff --git a/' + path + ' b/' + path)
          .map((b) => b.chat.functionName),
        path,
        tests,
      );
    candidate?.set(path, next);
    return digest(next);
  });
}
