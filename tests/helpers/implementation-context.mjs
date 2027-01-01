import assert from 'node:assert/strict';
import { once } from 'node:events';
import { fixture, reply } from './ai-provider.mjs';
import { answer, candidate, clear, attachSpec } from './chat-candidates.mjs';
import { localFetch } from './local-fetch.mjs';
import { stopServer } from './stop-server.mjs';
import { readProjects, updateProjects } from '../../app/storage/projects.mjs';
import { server } from '../../app/server/web.mjs';

export const chat = '/api/ai-rules/instructions?chat';
export const creation = (path, text = 'one\ntwo\n') => {
  const lines = text.split('\n').slice(0, -1);
  return (
    `diff --git a/${path} b/${path}\nnew file mode 100644\n--- /dev/null\n+++ b/${path}\n` +
    `@@ -0,0 +1,${lines.length} @@\n` +
    lines.map((line) => '+' + line + '\n').join('')
  );
};
export const propose = (...paths) => ({
  ...clear,
  candidates: [
    { ...candidate, targets: paths.map((path) => ({ path, functionName: 'ファイル全体' })) },
  ],
});
export function generated(...changes) {
  const value = answer(
    changes.map(([, patch]) => patch).join(''),
    changes.map(([path]) => path + ' の変更'),
  );
  changes.forEach(([path], i) => (value.blocks[i].path = path));
  return value;
}

// 実際の HTTP サーバーを通し、外部の AI だけを合成応答に置き換える。
export async function start(t, prepare = () => {}) {
  const { c, input } = fixture(t);
  prepare(c.root);
  const old = process.env.ANTHROPIC_API_KEY;
  process.env.ANTHROPIC_API_KEY = 'synthetic-only';
  t.after(() => {
    if (old === undefined) delete process.env.ANTHROPIC_API_KEY;
    else process.env.ANTHROPIC_API_KEY = old;
  });
  updateProjects(c, (db) => {
    const p = db.projects[0];
    attachSpec(p);
    const table = {
      id: 'CHECKLIST-a',
      purpose: 'implementation',
      title: '実装観点',
      items: [{ id: 'ITEM-a', text: '範囲を確認する' }],
    };
    const design = { id: 'DESIGN-z', type: 'DESIGN', title: '別設計', content: '別の設計本文' };
    p.checklists = [table];
    p.documents.push(design);
    p.records.push(table, design);
    p.tasks[0].description = '見出しの作業';
  });
  const http = globalThis.fetch;
  const sent = [];
  const replies = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url !== 'https://api.anthropic.com/v1/messages') return http(url, options);
    sent.push(JSON.parse(options.body));
    assert.ok(replies.length, '想定外の外部送信');
    return reply(replies.shift());
  });
  let url;
  t.mock.method(console, 'log', (line) => {
    if (String(line).startsWith('Dashboard: ')) url = new URL(line.slice(11));
  });
  const srv = server(c, 0);
  t.after(() => stopServer(srv));
  await once(srv, 'listening');
  const call = async (path, body, authorized = true) => {
    const response = await localFetch(url.origin + path, {
      method: body ? 'POST' : 'GET',
      headers: {
        Origin: url.origin,
        'Content-Type': 'application/json',
        ...(authorized ? { Authorization: 'Bearer ' + url.hash.slice(1) } : {}),
      },
      body: body && JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() };
  };
  const ok = async (path, body) => {
    const result = await call(path, body);
    assert.equal(result.status, 200, JSON.stringify(result.body));
    return result.body;
  };
  const ids = { projectId: 'PROJECT-a', taskId: 'TASK-a' };
  const impact = (body) => ok('/api/implementation/impact', { ...ids, ...body });
  const body = (extra) => {
    const paths = extra.targetPaths ?? [];
    return {
      ...input,
      targetPaths: paths,
      chatStage: extra.comparisonId ? 'generate' : 'compare',
      policy: { allowedPaths: paths, deniedPaths: [], maxFiles: paths.length || 25, maxLines: 20 },
      ...extra,
    };
  };
  const review = async (extra) => {
    const draft = body(extra);
    const { previewId } = await ok(chat, { ...draft, action: 'preview' });
    const confirmed = { ...draft, previewId };
    return [confirmed, await ok(chat, { ...confirmed, action: 'providerPreview' })];
  };
  const send = async (extra, response, more = {}) => {
    const [draft, { confirmation, ...shown }] = await review(extra);
    replies.push(response);
    const result = await ok(chat, {
      ...draft,
      action: 'send',
      approved: true,
      confirmation,
      ...more,
    });
    // 確認対象の値は画面側だけを伏せるため、送信内容とは一致しない。
    if (!shown.cautions) assert.deepEqual(sent.at(-1), shown.payload);
    return { ...result, shown };
  };
  const project = () => readProjects(c).projects[0];
  const take = (resultId) => {
    const row = project().aiResults.find((r) => r.resultId === resultId);
    return call('/api/implementation/propose', {
      ...ids,
      resultId,
      instructionId: row.instructionId,
      checklistId: 'CHECKLIST-a',
      itemId: 'ITEM-a',
    });
  };
  const approve = async (change, blockIds) => {
    const { gitRoot, selectionRevision } = await ok('/api/implementation');
    return call('/api/implementation/apply', {
      ...ids,
      gitRoot,
      selectionRevision,
      changeId: change.id,
      digest: change.digest,
      approved: true,
      blockIds,
    });
  };
  return { c, root: c.root, url, replies, call, ok, ids, impact, body, review, send, sent, project, take, approve };
}
export const content = (shown) => shown.payload.messages[0].content;
