import {
  generateTestCases,
  proposalIssue,
  selectProposals,
  proposalTool,
} from '../services/testing/proposals.mjs';
import { enabled, requireTool, settingsRevision } from '../services/review/tools.mjs';
import {
  fingerprint,
  scope,
  conditions,
  fragments,
  approvalContext,
  current,
  testTable,
  matchesSources,
  reviewCase,
} from '../services/testing/current.mjs';
import { createRequire } from 'node:module';
import { buildTest, evaluate, generateCases, testSource } from '../services/testing/cases.mjs';

export { current, reviewCase };

// 共通基盤は利用時に読み込み、他のルートには影響させない。
function dependencies() {
  const require = createRequire(import.meta.url);
  return { ...require('../storage/projects.mjs'), ...require('../core/trace.mjs') };
}

function active(db, id) {
  const project = db.projects.find((p) => p.id === id && p.id === db.activeProjectId);
  if (!project) throw new Error('作業中のプロジェクトを指定してください。');
  return project;
}

function generate(project, body, api, mode = 'manual') {
  let { selectedItems, changeId, designId, scenarios, specIds } = body;
  if (mode !== 'manual') requireTool(project, proposalTool.name);
  if (!Array.isArray(selectedItems) || !selectedItems.length)
    throw new Error('観点を選択してください。');
  const items = selectedItems.map((pair) => {
    const table = testTable(project, pair?.checklistId);
    const item = table?.items.find((i) => i.id === pair?.itemId);
    if (!pair?.checklistId || !pair.itemId || !item)
      throw new Error('テスト観点の所属を確認してください。');
    return { id: item.id, text: item.text, checklistId: table.id };
  });
  const change = project.records.find((r) => r.id === changeId);
  const sourceHash = fingerprint(project, change, designId);
  if (!sourceHash || !changeId.startsWith('CHANGE-') || !designId.startsWith('DESIGN-')) {
    throw new Error('変更案と設計資料を指定してください。');
  }
  const shared = scope(project, changeId, designId);
  if (!shared) throw new Error('共通仕様または変更案と設計資料の直接の関連が必要です。');
  if (specIds === undefined) specIds = shared;
  if (
    !Array.isArray(specIds) ||
    (shared.length && !specIds.length) ||
    specIds.some((id) => !shared.includes(id))
  )
    throw new Error('検証対象は共通仕様から選択してください。');
  specIds = [...new Set(specIds)];
  if (mode === 'manual' && scenarios === undefined) {
    const content = project.documents?.find((doc) => doc.id === designId)?.content;
    try {
      scenarios = JSON.parse(content).scenarios.filter((s) =>
        items.some((item) => item.id === s.itemId),
      );
    } catch {
      throw new Error('設計資料の scenarios を JSON で指定してください。');
    }
  }
  let cases =
    mode === 'manual'
      ? generateCases(scenarios, items)
      : generateTestCases(project, body, specIds, items, settingsRevision(project));
  if (mode === 'preview') return cases;
  if (mode === 'register') cases = selectProposals(cases, body);
  if (items.some((item) => !cases.some((row) => row.itemId === item.id)))
    throw new Error('選択した全観点に設計条件が必要です。');
  const approvalHash = approvalContext(project, change, designId);
  const evidence = approvalHash
    ? {
        approvalHash,
        approvalCount: change.approvals.length,
        patchDigest: change.digest,
        fragments: fragments(change.patch),
      }
    : {};
  return cases.map((row) => {
    const checklistId = items.find((item) => item.id === row.itemId).checklistId;
    if (row.proposal) {
      const existing = project.testCases?.find(
        (r) => r.proposal?.identity === row.proposal.identity && current(project, r),
      );
      if (existing) return existing;
    }
    const id = api.createId('TEST');
    const record = {
      ...row,
      id,
      checklistId,
      changeId,
      designId,
      specIds,
      sourceHash,
      ...evidence,
    };
    record.conditionsHash = conditions(record);
    (project.testCases ??= []).push(record);
    api.upsertRecord(project, { id, title: row.title, specIds });
    for (const [toId, relation] of [
      [changeId, 'verifies'],
      [designId, 'basedOn'],
      [checklistId, 'uses'],
    ]) {
      api.linkRecords(project, { fromId: id, toId, relation });
    }
    return { ...record, source: testSource(record) };
  });
}

function findCase(project, caseId) {
  const row = project.testCases?.find((t) => t.id === caseId);
  if (!row || !matchesSources(project, row))
    throw new Error('対象が存在しないか、変更されています。再生成してください。');
  const reason = proposalIssue(project, row);
  if (reason) throw new Error('未確認：' + reason);
  if (row.proposal?.incomplete)
    throw new Error('未確認の条件があります。仕様と設計を補って再作成してください。');
  return row;
}

function saveRun(project, row, result, api) {
  const id = api.createId('RUN');
  const run = { ...result, id, executedAt: new Date().toISOString() };
  row.runs.push(run);
  row.status = run.status;
  // 関連検索は実行履歴への参照のみ。現行の判定は取得時に current で評価する。
  api.upsertRecord(project, {
    id,
    title: row.title + ' / 実行履歴 ' + run.executedAt,
    caseId: row.id,
    historical: true,
    specIds: row.specIds,
  });
  api.linkRecords(project, { fromId: id, toId: row.id, relation: 'executes' });
  return run;
}

// 実装の実行中はロックを保持せず、保存時に対象を再確認する。
export async function runLocal(c, { projectId, caseId }, implementation, api = dependencies()) {
  const project = active(api.readProjects(c), projectId);
  const result = await buildTest(findCase(project, caseId), implementation)();
  return api.updateProjects(c, (db) => {
    const latest = active(db, projectId);
    return saveRun(latest, findCase(latest, caseId), result, api);
  });
}

export function handle({ c, method, url, body }, services) {
  if (method === 'GET' && url.pathname === '/api/testing') {
    const api = services ?? dependencies();
    const project = active(api.readProjects(c), url.searchParams.get('projectId'));
    const specId = url.searchParams.get('specId');
    const cases = (project.testCases ?? []).flatMap((row) => {
      const shared = scope(project, row.changeId, row.designId);
      const specIds = row.specIds.filter((id) => shared?.includes(id));
      if (specId && !specIds.includes(specId)) return [];
      return [{ ...reviewCase(project, row, shared), specIds }];
    });
    return { projectId: project.id, cases, proposalsEnabled: enabled(project, proposalTool.name) };
  }
  if (method === 'POST' && url.pathname === '/api/testing/generate_test_cases') {
    const api = services ?? dependencies();
    const project = active(api.readProjects(c), body?.projectId);
    return { candidates: generate(project, body, api, 'preview') };
  }
  if (
    method !== 'POST' ||
    !['/api/testing/generate', '/api/testing/record', '/api/testing/register'].includes(
      url.pathname,
    )
  )
    return;
  const api = services ?? dependencies();
  return api.updateProjects(c, (db) => {
    const project = active(db, body?.projectId);
    if (url.pathname === '/api/testing/register')
      return { cases: generate(project, body, api, 'register') };
    if (url.pathname === '/api/testing/generate') return { cases: generate(project, body, api) };
    const row = findCase(project, body.caseId);
    return saveRun(project, row, evaluate(row, body.actual), api);
  });
}
