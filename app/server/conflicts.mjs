import { claudeKey } from '../integrations/ai-session.mjs';
import { checkText, maxTokens, model } from '../integrations/claude.mjs';
import { trackedFiles } from '../core/ai-results.mjs';
import { fileVersion } from '../core/chat-plan.mjs';
import { reviewCautions } from '../core/secret-text.mjs';
import * as trace from '../core/trace.mjs';
import { applyInspection } from '../services/inspection/checklists.mjs';
import * as past from '../services/review/conflict-history.mjs';
import * as conflicts from '../services/review/conflicts.mjs';
import { conflictTool, enabled, requireTool } from '../services/review/tools.mjs';
import { readProjects, updateProjects } from '../storage/projects.mjs';
import { edit as editRule } from './ai-rules.mjs';
import { attachments } from './attachments.mjs';
import { confirmedSend } from './confirmed-send.mjs';
import { saveDocument } from './design.mjs';

const { requireValid } = conflicts;
const guidance = {
  size: '送信内容が大きすぎます。一度に直す矛盾を減らしてください。',
  timeout: '時間内に回答が届きませんでした。一度に直す矛盾を減らしてください。',
  refused: 'AI の提供元が回答を見送りました。直し方を具体的に書いてください。',
  truncated: '回答が長さの上限に達しました。一度に直す矛盾を減らしてください。',
};

function select(db, projectId) {
  const project = db.projects.find((p) => p.id === projectId);
  requireValid(
    project && project.id === db.activeProjectId,
    '作業中のプロジェクトが変わりました。再読み込みしてください。',
  );
  return project;
}
function latest(project, { taskId, comparisonId }) {
  const row = conflicts.comparisons(project, taskId).at(-1);
  requireValid(
    row && row.resultId === comparisonId,
    '新しい照合結果があります。古い箇所には反映しません。画面を更新してください。',
  );
  return row;
}

// 引用したファイルが照合時のままかを、ほかの処理と同じ安全な読取りで確かめる。
function reader(project, row) {
  const versions = new Map();
  const paths = new Set(
    (row.places ?? []).flat().flatMap((p) => (p.line && p.version ? [p.from] : [])),
  );
  try {
    // 通常はまとめて読む。1件でも変わっていれば、どのファイルかを個別に確かめる。
    if (paths.size)
      for (const file of trackedFiles(project, [...paths]))
        versions.set(file.path, fileVersion(file.text));
  } catch {
    versions.clear();
  }
  return (path) => {
    if (!versions.has(path)) {
      try {
        versions.set(path, fileVersion(trackedFiles(project, [path])[0].text));
      } catch {
        versions.set(path, null);
      }
    }
    return versions.get(path);
  };
}
const describe = (project, row, originals = () => [], readFile = reader(project, row)) =>
  conflicts.describe(project, row, { readFile, originals });

// 原本の有無は案内にだけ使う。原本そのものは読まず、書き換えもしない。
async function originalNames(c, project, row) {
  const names = new Map();
  for (const { kind, sourceId } of row?.snapshot.evidence ?? []) {
    const owner = conflicts.originalKind({ kind });
    const key = kind + ':' + sourceId;
    if (!owner || names.has(key)) continue;
    const query = new URLSearchParams({ projectId: project.id, kind: owner, ownerId: sourceId });
    try {
      const items = await attachments(c, new URL('http://localhost/?' + query));
      names.set(key, items.map((item) => item.name));
    } catch {
      names.set(key, []);
    }
  }
  return ({ kind, key }) =>
    names.get(kind === 'viewpoint' ? kind + ':' + key.split(':')[1] : key) ?? [];
}

async function view(c, projectId, taskId) {
  const project = select(readProjects(c), projectId);
  requireValid(project.tasks?.some((t) => t.id === taskId), 'タスクを選び直してください。');
  const row = conflicts.comparisons(project, taskId).at(-1);
  const newest = project.aiResults?.findLast((r) => r.taskId === taskId && r.chatStage === 'compare');
  const base = { projectId, taskId, enabled: enabled(project, conflictTool.name) };
  const history = past.history(project, taskId);
  const shown = history.map(past.publicRecord);
  if (!row) return { ...base, comparisonId: null, findings: [], applied: 0, history: shown };
  const fix = project.conflictFixes?.[row.resultId];
  return {
    ...base,
    comparisonId: row.resultId,
    editLimit: conflicts.limits.edits,
    status: row.comparison.status,
    createdAt: row.createdAt,
    // 後の照合が終わっていない間も、確認済みの結果がどれかを示す。
    unfinished: newest !== row,
    findings: describe(project, row, await originalNames(c, project, row)),
    proposal: conflicts.publicProposal(project, row),
    applied: conflicts.active(fix).length,
    code: conflicts.active(fix).some((a) => a.code),
    // この照合の後に元へ戻した件数。戻した後も、再照合するまで結果は古い。
    undone: history.filter((a) => a.undoneAt > row.createdAt).length,
    history: shown,
    request: fix?.request ?? row.request ?? null,
    previous: past.outcome(project, row),
    conditions: past.conditions(project, row),
  };
}

function prepare(project, row, ids) {
  requireTool(project, conflictTool.name);
  const material = conflicts.material(project, row, describe(project, row), ids, (name) =>
    name ? enabled(project, name) : true,
  );
  for (const tool of material.tools) requireTool(project, tool);
  const { input } = material;
  const parts = [
    ...input.conflicts.flatMap((f) => [
      ['直し方の入力', f.instruction],
      ...['part', 'impact', 'question', 'resolution', 'reason'].map((k) => ['矛盾の説明', f[k] ?? '']),
      ...f.quotes.flatMap((q) => [
        [q.kind + 'の引用', q.text],
        [q.kind + 'の名前', q.name],
      ]),
    ]),
    ...input.targets.flatMap((t) => [
      [t.kind + 'の名前', t.title],
      [t.kind + '　' + t.title, t.text],
    ]),
  ];
  for (const [, value] of parts) checkText(value);
  return {
    material,
    message: {
      model,
      max_tokens: maxTokens,
      system: conflicts.prompt,
      messages: [{ role: 'user', content: JSON.stringify(input) }],
    },
    review: reviewCautions(parts),
  };
}

async function propose({ c, body, session }, services) {
  const { projectId, taskId, comparisonId, provider } = body;
  const ready = (db) => {
    const project = select(db, projectId);
    const row = latest(project, body);
    return { project, row, ...prepare(project, row, body.conflicts) };
  };
  const { preview, text } = await confirmedSend(
    {
      c,
      body,
      session,
      purpose: ['conflicts', projectId, taskId, comparisonId, body.conflicts],
      prepare: () => ready(readProjects(c)),
      // 形式と範囲の違反は、理由を分けて伝えるため受信後に調べる。
      validate(raw) {
        requireValid(typeof raw === 'string' && Buffer.byteLength(raw) <= 128 * 1024);
        return raw;
      },
      tooLarge: '送信全体を128 KiB以内にしてください。一度に直す矛盾を減らしてください。',
      failed: '修正案を作成できませんでした。選択と入力は残しています。',
      guidance,
    },
    services,
  );
  if (preview) return preview;
  return updateProjects(c, (db) => {
    const { project, row, material } = ready(db);
    const answer = conflicts.readAnswer(text, material, checkText);
    const findings = describe(project, row);
    return { proposalId: conflicts.proposeAnswer(project, row, findings, answer, provider).id };
  });
}

function save(project) {
  return (target, content, changes) => {
    if (target.kind === 'viewpoint') {
      const table = project.checklists.find((t) => t.id === target.sourceId);
      applyInspection(
        project,
        {
          action: 'update',
          checklistId: table.id,
          title: table.title,
          purpose: table.purpose,
          changes: [{ id: target.itemId, text: content }],
        },
        trace,
      );
    } else if (target.kind === 'rule')
      editRule(
        project,
        project.aiRules,
        { action: 'update', kind: 'RULE', id: target.sourceId, title: target.title, text: content },
        trace,
      );
    else
      saveDocument(
        project,
        {
          action: 'update',
          id: target.sourceId,
          content,
          draftUndo: changes,
          undoRevision: project.draftUndos?.[target.sourceId]?.revision ?? null,
        },
        trace,
      );
  };
}

// 反映した場合に増えるタスクと影響するタスク。承認の前に示し、反映のときに同じ内容かを確かめる。
function effects(project, row, body) {
  const proposal = project.conflictFixes?.[row.resultId]?.proposal;
  const sources = (proposal?.edits ?? [])
    .filter((e) => body.edits?.includes?.(e.id))
    .map((e) => conflicts.target(project, row, e.target))
    .filter(Boolean);
  return past.effects(project, row.taskId, sources, (copy) => {
    const again = latest(copy, body);
    conflicts.apply(copy, again, { ...body, approved: true }, save(copy));
  });
}

export async function handle({ c, method, url, body, session = c }, services) {
  const sending = url.pathname === '/api/conflicts/propose';
  if (!sending && url.pathname !== '/api/conflicts') return;
  if (method === 'GET' && !sending)
    return view(c, url.searchParams.get('projectId'), url.searchParams.get('taskId'));
  if (method !== 'POST' || url.search) return;
  requireValid(body && typeof body === 'object' && !Array.isArray(body));
  const key = claudeKey();
  requireValid(!key || !JSON.stringify(body).includes(key), '認証情報は入力できません。');
  if (sending) return propose({ c, body, session }, services);
  const { action, taskId } = body;
  requireValid(['save', 'draft', 'check', 'apply', 'undoCheck', 'undo'].includes(action));
  if (action === 'check') {
    const project = select(readProjects(c), body.projectId);
    return effects(project, latest(project, body), body);
  }
  if (action === 'undoCheck') {
    const project = select(readProjects(c), body.projectId);
    const row = conflicts.comparisons(project, taskId).at(-1);
    return past.undoPlan(project, row, taskId, body.recordId, save);
  }
  return updateProjects(c, (db) => {
    const project = select(db, body.projectId);
    if (action === 'undo') {
      past.undo(project, conflicts.comparisons(project, taskId).at(-1), body, save);
      return { undone: true };
    }
    const row = latest(project, body);
    if (action === 'apply') {
      requireValid(body.approved === true, '明示的な承認が必要です。');
      past.requireSeen(effects(project, row, body), body.impact);
      conflicts.apply(project, row, body, save(project));
      return { applied: body.edits.length };
    }
    // 入力の保存と手入力の案はコードの位置を使わない。自動保存のたびに Git を読まない。
    const findings = describe(project, row, undefined, () => null);
    conflicts.saveItems(project, row, findings, body.items ?? {});
    if (action === 'save') return { saved: true };
    return { proposalId: conflicts.draft(project, row, findings, body.conflicts).id };
  });
}
