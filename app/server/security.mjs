import { checks, inspectBlocks } from '../services/security/check.mjs';
import { inspectable, inspectionContext, needsRecheck } from '../services/security/recheck.mjs';
import { confirmation, scannedRanges, standings } from '../services/security/standing.mjs';
import { history, index, readName, sign } from '../services/projects/signoffs.mjs';
import { existsSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { digest } from '../core/patch.mjs';

// 復元と保存に同じ版を使う。本文は返さず、承認・仕様・検査条件の変更も区別する。
function changeVersion(row) {
  if (typeof row.digest !== 'string' || !/^[a-f0-9]{64}$/.test(row.digest)) return;
  if (typeof row.patch === 'string' && digest(row.patch) !== row.digest) return;
  return digest(JSON.stringify(row));
}

function changeVersions(records) {
  const versions = {};
  for (const row of records) {
    if (!row.id.startsWith('CHANGE-') || !inspectable(row)) continue;
    const version = changeVersion(row);
    if (version) versions[row.id] = version;
  }
  return versions;
}

// 共通モジュールの読み込みは該当ルートだけに限定する。
async function dependencies() {
  const projectsUrl = new URL('../storage/projects.mjs', import.meta.url);
  const traceUrl = new URL('../core/trace.mjs', import.meta.url);
  if (!existsSync(projectsUrl) || !existsSync(traceUrl))
    throw new Error('プロジェクト管理基盤が必要です。');
  const storage = await import(projectsUrl);
  const trace = await import(traceUrl);
  return { ...storage, ...trace };
}

function active(db) {
  const project = db.projects.find((p) => p.id === db.activeProjectId);
  if (!project) throw new Error('プロジェクトを選択してください。');
  return project;
}

function editTable(body, id) {
  const { name, items } = body;
  if (
    typeof name !== 'string' ||
    !name.trim() ||
    name.length > 100 ||
    !Array.isArray(items) ||
    !items.length ||
    items.length > Object.keys(checks).length ||
    items.some((item) => typeof item !== 'string' || !Object.hasOwn(checks, item)) ||
    new Set(items).size !== items.length
  )
    throw new Error('観点表名と確認項目を確認してください。');
  return { id, name: name.trim(), items: [...items] };
}

// 検査では外せない結果（古い形式、削除したファイル、誤検出など）を人の判断で解消する。
// 利用者が見た変更案、観点表、検査していないファイルが今と同じ場合だけ受け付ける。
function confirmResult(
  project,
  data,
  { resultId, expectedChangeVersion, expectedItems, acceptedUnchecked },
  db,
) {
  const row = standings(project).find((r) => r.result.id === resultId);
  if (!row) throw new Error('検査の記録が見つかりません。');
  if (!row.confirmable)
    throw new Error('確認済みにできません。現在の変更案を検査し、最新の記録を確認してください。');
  const { change } = row;
  const version = changeVersion(change);
  if (!version || expectedChangeVersion !== version)
    throw new Error('変更案の版が一致しません。最新の変更案を確認してください。');
  const table = data.tables.find((t) => t.id === row.result.table?.id);
  if (!isDeepStrictEqual(expectedItems, table?.items ?? null))
    throw new Error('観点表の確認項目が変更されました。最新の表と記録を確認してください。');
  if (!isDeepStrictEqual(acceptedUnchecked, row.unchecked))
    throw new Error('現在の変更案で検査していないファイルがあります。対象を確認してください。');
  row.result.confirmation = confirmation(change, table);
  const { confirmedAt } = row.result.confirmation;
  sign(db, project, 'securityConfirm', resultId, {}, confirmedAt);
  return { id: resultId, confirmation: row.result.confirmation };
}

function update(db, project, body, { createId, upsertRecord, linkRecords }) {
  const data = (project.security ??= { tables: [], results: [] });
  if (body.action === 'create') {
    const table = editTable(body, createId('SECTABLE'));
    data.tables.push(table);
    return table;
  }
  if (body.action === 'confirm') return confirmResult(project, data, body, db);
  const index = data.tables.findIndex((t) => t.id === body.tableId);
  if (index < 0) throw new Error('セキュリティ観点表が見つかりません。');
  const table = data.tables[index];
  if (body.action === 'update') return (data.tables[index] = editTable(body, table.id));
  if (body.action === 'delete') {
    data.tables.splice(index, 1);
    return { id: table.id };
  }
  if (body.action !== 'inspect') throw new Error('操作を確認してください。');
  // 旧クライアントは省略可能。画面で確認した項目は保存と同じロック内で照合する。
  if (Object.hasOwn(body, 'expectedItems') && !isDeepStrictEqual(body.expectedItems, table.items))
    throw new Error('観点表の確認項目が変更されました。最新の表を確認して再検査してください。');
  const change = project.records.find((r) => r.id === body.changeId && r.id.startsWith('CHANGE-'));
  if (!change) throw new Error('対象の変更案が見つかりません。');
  if (change.status === 'superseded')
    throw new Error('再提案前の変更案は検査できません。最新の変更案を選択してください。');
  if (!inspectable(change)) throw new Error('検査できない変更案です。状態を確認してください。');
  if (
    Object.hasOwn(body, 'expectedChangeVersion') &&
    (typeof body.expectedChangeVersion !== 'string' ||
      body.expectedChangeVersion !== changeVersion(change))
  )
    throw new Error('変更案の版が一致しません。最新の変更案を確認して再検査してください。');
  const findings = inspectBlocks(body.blocks, table.items);
  const result = {
    id: createId('SEC'),
    changeId: change.id,
    specIds: [...change.specIds],
    table: structuredClone(table),
    context: inspectionContext(change),
    checkedAt: new Date().toISOString(),
    scanned: scannedRanges(body.blocks),
    findings,
  };
  if (typeof change.digest === 'string' && /^[a-f0-9]{64}$/.test(change.digest))
    result.changeDigest = change.digest;
  upsertRecord(project, { id: result.id, title: 'セキュリティ検知', specIds: result.specIds });
  linkRecords(project, { fromId: change.id, toId: result.id, relation: 'security' });
  data.results.push(result);
  return result;
}

export async function handle({ c, method, url, body }, load = dependencies) {
  if (url.pathname !== '/api/security' || !['GET', 'POST'].includes(method)) return;
  const api = await load();
  if (method === 'GET') {
    const db = api.readProjects(c);
    const project = active(db);
    const find = index(project);
    const { tables = [], results = [] } = project.security ?? {};
    const records = new Map(project.records.map((record) => [record.id, record]));
    const byId = new Map(tables.map((table) => [table.id, table]));
    const contexts = new Map();
    const judged = new Map(standings(project).map((row) => [row.result, row]));
    return {
      projectId: project.id,
      changeVersions: changeVersions(project.records),
      checks,
      tables,
      signer: readName(db),
      results: results.map((result) => {
        const change = records.get(result.changeId);
        const {
          standing = 'excluded',
          latest = false,
          confirmable = false,
          unchecked = [],
          change: active,
        } = judged.get(result) ?? {};
        // 確認済みにした日時と名前。以前の記録は、残っている日時だけを示す。
        const known = result.confirmation ? [result.confirmation.confirmedAt] : [];
        const confirmations = history(project, 'securityConfirm', result.id, known, find);
        return {
          ...result,
          ...(confirmations.length ? { confirmations } : {}),
          standing,
          latest,
          confirmable,
          unchecked,
          activeChangeId: active?.id,
          needsRecheck: needsRecheck(result, change, byId.get(result.table.id), contexts),
        };
      }),
    };
  }
  if (!body || typeof body !== 'object') throw new Error('操作を指定してください。');
  return api.updateProjects(c, (db) => {
    const project = active(db);
    if (body.projectId !== project.id) throw new Error('対象プロジェクトを再確認してください。');
    return update(db, project, body, api);
  });
}
