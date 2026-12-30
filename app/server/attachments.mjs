import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { readFileSync, writeFileSync, unlinkSync } from 'node:fs';
import {
  max,
  requireValid,
  directory,
  regular,
  validName,
  attachmentIndex,
  ownerKeys,
} from '../storage/attachments.mjs';
import { locked } from '../storage/state.mjs';
import { readProjects } from '../storage/projects.mjs';
import { transaction, originals, original, storeOriginal } from '../storage/sqlite.mjs';
let parsing = false;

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
  const orphan = q.get('orphan') === '1';
  if (orphan) requireValid(ownerId === null && ['list', 'download', 'delete'].includes(action));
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
    const keys = ownerKeys(project);
    if (ownerId) requireValid(keys.has(kind + ':' + ownerId), '添付対象が見つかりません。');
    return keys;
  }
  directory(c.dir);
  verify();
  if (upload) await preview(name, bytes);
  function run(keys, sql) {
    const { dir, items } = sql
      ? { items: originals(sql, projectId) }
      : attachmentIndex(c, projectId);
    if (upload) {
      requireValid(
        items.length < 100 && items.reduce((n, i) => n + i.size, bytes.length) <= 256 * 1024 * 1024,
        '案件ごとに100件、合計256 MiBまでです。',
      );
      const item = { id: randomUUID(), projectId, kind, ownerId, name, size: bytes.length };
      if (sql) {
        storeOriginal(sql, item, bytes);
        return item;
      }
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
    const selected = items.filter(
      (item) =>
        item.kind === kind &&
        (orphan ? item.ownerId && !keys.has(kind + ':' + item.ownerId) : item.ownerId === ownerId),
    );
    if (action === 'list') return selected;
    const item = selected.find((i) => i.id === id);
    requireValid(item, '添付が見つかりません。');
    if (sql) {
      const data = original(sql, item);
      if (action !== 'delete') return { item, data };
      sql.prepare('DELETE FROM originals WHERE project=? AND id=?').run(projectId, id);
      return { id };
    }
    const path = join(dir, id);
    requireValid(regular(path, max).size === item.size);
    if (action === 'delete') {
      unlinkSync(path);
      unlinkSync(path + '.json');
      return { id };
    }
    return { item, data: readFileSync(path) };
  }
  const result = locked(c, () => {
    const keys = verify();
    return c.sqlite ? transaction(c, (sql) => run(keys, sql), !!bytes) : run(keys);
  });
  if (action === 'download') return result.data;
  if (action === 'preview') {
    const view = await preview(result.item.name, result.data);
    verify();
    return view;
  }
  return result;
}
