import { randomUUID, createHash } from 'node:crypto';
import { join } from 'node:path';
import {
  mkdirSync,
  lstatSync,
  readFileSync,
  readdirSync,
  writeFileSync,
  unlinkSync,
} from 'node:fs';
import { locked } from '../storage/state.mjs';
import { readProjects } from '../storage/projects.mjs';
let parsing = false;

const max = 16 * 1024 * 1024;
function requireValid(value, message = '添付情報が不正です。') {
  if (!value) throw new Error(message);
}
function directory(path) {
  try {
    mkdirSync(path, { mode: 0o700 });
  } catch (e) {
    if (e.code !== 'EEXIST') throw e;
  }
  requireValid(lstatSync(path).isDirectory(), '添付保存先を確認してください。');
  return path;
}
function regular(path, limit) {
  const stat = lstatSync(path);
  requireValid(stat.isFile() && stat.nlink === 1 && stat.size <= limit);
  return stat;
}
function validName(name) {
  return (
    name && name.length <= 200 && !/[\p{Cc}<>:"/\\|?*]/u.test(name) && /\.(md|xlsx)$/i.test(name)
  );
}
async function preview(name, bytes) {
  if (/\.md$/i.test(name)) {
    try {
      const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      if (!text.includes('\0')) return { text };
    } catch {
      /* UTF-8の復号失敗も同じ入力エラーにする。 */
    }
    throw new Error('UTF-8 の Markdown を指定してください。');
  }
  requireValid(!parsing, 'Excelを解析中です。少し待って再試行してください。');
  parsing = true;
  try {
    const { workbook } = await import('./workbook.mjs');
    return { sheets: await workbook(bytes) };
  } catch (e) {
    if (e.code === 'ERR_MODULE_NOT_FOUND')
      throw new Error('Excelを使うには npm ci --omit=dev を実行してください。', { cause: e });
    throw new Error(
      e.message.startsWith('Excel') ? e.message : 'Excel の形式または展開量を確認してください。',
      {
        cause: e,
      },
    );
  } finally {
    parsing = false;
  }
}

export async function attachments(c, url, bytes) {
  const q = url.searchParams;
  const { projectId, kind, ownerId = null, id, action = 'list', name } = Object.fromEntries(q);
  requireValid(
    [...q.keys()].length === new Set(q.keys()).size &&
      projectId &&
      ['spec', 'inspection', 'rule'].includes(kind),
  );
  requireValid(ownerId === null || ownerId.length > 0);
  const upload = action === 'upload';
  requireValid(
    bytes ? upload || action === 'delete' : ['list', 'preview', 'download'].includes(action),
  );
  if (upload)
    requireValid(
      validName(name) && bytes.length && bytes.length <= max,
      '空ではない .md または .xlsx（16 MiB 以下）を選択してください。',
    );
  if (!upload && action !== 'list') requireValid(/^[0-9a-f-]{36}$/.test(id));

  function verify() {
    const db = readProjects(c);
    const project = db.projects.find((p) => p.id === projectId);
    requireValid(
      project && db.activeProjectId === projectId,
      '作業中のプロジェクトを再確認してください。',
    );
    const owners =
      kind === 'spec'
        ? project.documents
        : kind === 'inspection'
          ? project.checklists
          : project.aiRules?.rules;
    if (ownerId)
      requireValid(
        owners?.some((o) => o.id === ownerId && (kind !== 'spec' || o.type === 'SPEC')),
        '添付対象が見つかりません。',
      );
  }
  directory(c.dir);
  verify();
  if (upload) await preview(name, bytes);
  const result = locked(c, () => {
    verify();
    const root = directory(join(c.dir, 'attachments'));
    const dir = directory(
      join(root, createHash('sha256').update(JSON.stringify(projectId)).digest('hex')),
    );
    const files = readdirSync(dir).filter((n) => /^[0-9a-f-]{36}\.json$/.test(n));
    const items = files.map((file) => {
      const path = join(dir, file);
      regular(path, 8192);
      const item = JSON.parse(readFileSync(path, 'utf8'));
      requireValid(
        item.id + '.json' === file &&
          item.projectId === projectId &&
          validName(item.name) &&
          Number.isInteger(item.size) &&
          item.size > 0 &&
          item.size <= max,
      );
      return item;
    });
    if (upload) {
      requireValid(
        items.length < 100 && items.reduce((n, i) => n + i.size, bytes.length) <= 256 * 1024 * 1024,
        '案件ごとに100件、合計256 MiBまでです。',
      );
      const item = { id: randomUUID(), projectId, kind, ownerId, name, size: bytes.length };
      const path = join(dir, item.id);
      writeFileSync(path, bytes, { flag: 'wx', mode: 0o600 });
      try {
        writeFileSync(path + '.json', JSON.stringify(item), { flag: 'wx', mode: 0o600 });
      } catch (e) {
        unlinkSync(path);
        throw e;
      }
      return item;
    }
    const selected = items.filter((item) => item.kind === kind && item.ownerId === ownerId);
    if (action === 'list') return selected;
    const item = selected.find((i) => i.id === id);
    requireValid(item, '添付が見つかりません。');
    const path = join(dir, id);
    requireValid(regular(path, max).size === item.size);
    if (action === 'delete') {
      unlinkSync(path);
      unlinkSync(path + '.json');
      return { id };
    }
    return { item, data: readFileSync(path) };
  });
  if (action === 'download') return result.data;
  if (action === 'preview') {
    const view = await preview(result.item.name, result.data);
    verify();
    return view;
  }
  return result;
}
