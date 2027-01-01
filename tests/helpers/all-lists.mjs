import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { server } from '../../app/server/web.mjs';
import { openRegistry, updateProjects } from '../../app/storage/projects.mjs';
import { snapshot, context } from '../../app/integrations/git.mjs';
import { instructionVersion, snapshotTargets } from '../../app/core/ai-results.mjs';
import { clear } from './chat-candidates.mjs';
import { mockGitHub } from './github.mjs';
import { git, patch, planFile, run, setup } from './review.mjs';
import { reply } from './ai-provider.mjs';
import { stopServer } from './stop-server.mjs';
import { taskRecords } from './review-browser.mjs';

const projectId = 'PROJECT-a';

// すべての一覧に2件以上の合成データを入れる。外部の AI と GitHub は模擬応答に置き換える。
export async function allLists(t) {
  const lines = Array.from({ length: 24 }, (_, i) => i + '\n');
  const { repo, aux, file } = setup(t, 'note.txt', lines.join(''));
  for (const name of ['second.txt', 'third.txt']) writeFileSync(join(repo, name), 'one\n');
  git(repo, 'add', '.');
  git(repo, '-c', 'user.name=Test', '-c', 'user.email=test@example.test', 'commit', '-qm', 'more');
  for (const name of ['feature/search', 'feature/sort']) git(repo, 'branch', name);
  git(repo, 'remote', 'add', 'origin', 'git@github.com:Team/Repo.git');
  run(repo, 'start', planFile(aux));
  writeFileSync(join(repo, 'second.txt'), 'staged\n');
  git(repo, 'add', 'second.txt');
  const root = context(repo).root;
  const registry = openRegistry(null, aux);
  const documents = [
    {
      id: 'SPEC-a',
      type: 'SPEC',
      title: '保存の仕様',
      content: '整数範囲：1〜10\n正常系：保存\n異常系：拒否\n境界値：保存',
    },
    { id: 'SPEC-b', type: 'SPEC', title: '検索の仕様', content: '一致した項目を表示する。' },
    {
      id: 'DESIGN-a',
      type: 'DESIGN',
      title: '保存の設計',
      content: '前提条件：ログイン済み\n手順：数量を保存',
      specIds: ['SPEC-a'],
      sourceIds: ['SPEC-a'],
    },
    {
      id: 'DESIGN-b',
      type: 'DESIGN',
      title: '検索の設計',
      content: '部分一致で探す。',
      specIds: ['SPEC-a'],
      sourceIds: ['SPEC-a'],
    },
  ].map((doc) => ({ specIds: doc.type === 'SPEC' ? [doc.id] : [], sourceIds: [], ...doc }));
  const plans = [
    {
      id: 'PLAN-1',
      title: '保存の計画',
      specIds: ['SPEC-a'],
      sourceIds: ['SPEC-a'],
      steps: ['STEP-1', 'STEP-2'].map((id, i) => ({
        id,
        title: '工程' + (i + 1),
        specIds: ['SPEC-a'],
        dependsOn: i ? ['STEP-1'] : [],
      })),
    },
    { id: 'PLAN-2', title: '検索の計画', specIds: ['SPEC-b'], sourceIds: ['SPEC-b'], steps: [] },
  ];
  const checkpoint = {
    checked: ['入力欄', '保存先'],
    remaining: ['検索', '並び順'],
    note: '',
    savedAt: '2026-01-01T00:00:00.000Z',
  };
  const tasks = [
    ['入力欄を追加', 'done'],
    ['保存処理を実装', 'pending'],
    ['検索処理を実装', 'in_progress', { checkpoint }],
    ['一覧を確認', 'awaiting_approval'],
    ['表示を確認', 'awaiting_approval'],
    ['文言を修正', 'done'],
  ].map(([title, status, extra], i) => ({
    id: 'TASK-' + i,
    title,
    status,
    planId: 'PLAN-1',
    stepId: 'STEP-1',
    specIds: ['SPEC-a'],
    dependsOn: i === 1 ? ['TASK-0'] : [],
    checkpoint: null,
    ...extra,
  }));
  const checklists = ['implementation', 'review', 'test'].map((purpose, i) => ({
    id: 'CHECKLIST-' + i,
    purpose,
    title: ['実装観点', 'レビュー観点', 'テスト観点'][i],
    items: ['入力を確認', '保存を確認'].map((text, j) => ({ id: 'ITEM-' + i + j, text })),
  }));
  const rules = ['命名の規約', '例外の規約'].map((title, i) => ({
    id: 'RULE-' + i,
    title,
    text: '短くする。',
  }));
  const templates = ['依頼の雛形', '修正の雛形'].map((title, i) => ({
    id: 'TEMPLATE-' + i,
    title,
    text: '日本語で依頼する。',
  }));
  const changes = ['保存の変更', '検索の変更'].map((title, i) => ({
    id: 'CHANGE-' + i,
    title,
    specIds: ['SPEC-a'],
    digest: String(i).repeat(64),
    status: 'proposed',
  }));
  const data = taskRecords(tasks, plans);
  const instructions = ['入力の確認を追加', '保存の確認を追加'].map((instruction, i) => ({
    id: 'INSTRUCTION-' + i,
    taskId: 'TASK-1',
    ai: 'Claude',
    instruction,
    ruleIds: ['RULE-0'],
    templateId: 'TEMPLATE-0',
    createdAt: '2026-01-0' + (i + 1) + 'T00:00:00.000Z',
    policy: { allowedPaths: ['note.txt'], deniedPaths: [], maxFiles: 1, maxLines: 9 },
  }));
  const project = {
    id: projectId,
    name: '合成案件',
    directory: root,
    defaults: {},
    ...data,
    documents,
    checklists,
    aiRules: { rules, templates, instructions },
    impacts: {
      'TASK-1': {
        id: 'IMPACT-a',
        stepId: 'STEP-1',
        root,
        base: snapshot(context(repo)),
        direct: ['note.txt', 'second.txt'].map((file) => ({ file })),
      },
    },
  };
  project.records.push(
    ...[...documents, ...checklists, ...rules, ...templates, ...changes].map(
      ({ id, title, specIds = [], digest, status }) => ({
        id,
        title,
        specIds,
        ...(digest && { digest, status }),
      }),
    ),
  );
  const before = lines.join('');
  const diff = patch(aux, repo, before, 'first\n' + before.replace('23\n', 'last\n'));
  assert.equal(readFileSync(file, 'utf8'), before);
  project.aiResults = [
    {
      projectId,
      taskId: 'TASK-1',
      instructionId: 'INSTRUCTION-1',
      analysisId: 'IMPACT-a',
      resultId: 'RESULT-1',
      ai: 'Claude',
      status: 'success',
      ...snapshotTargets(project, 'TASK-1', instructions[1].policy, ['note.txt']),
      instructionVersion: instructionVersion(project, instructions[1]),
      text: JSON.stringify({
        patch: readFileSync(diff, 'utf8'),
        blocks: [{ reason: '先頭の追加' }, { reason: '末尾の置換' }],
      }),
    },
  ];
  updateProjects(registry, (db) => {
    db.activeProjectId = projectId;
    db.projects.push(project, {
      id: 'PROJECT-b',
      name: '空の案件',
      directory: aux,
      records: [],
      links: [],
    });
  });

  const old = process.env.ANTHROPIC_API_KEY;
  process.env.ANTHROPIC_API_KEY = 'synthetic-only';
  delete process.env.ACH_GITHUB_CLIENT_ID;
  t.after(() => {
    if (old === undefined) delete process.env.ANTHROPIC_API_KEY;
    else process.env.ANTHROPIC_API_KEY = old;
  });
  const github = mockGitHub();
  const pulls = [2, 4].map((number) => ({ number, title: '変更' + number, draft: true }));
  const issues = [1, 3].map((number) => ({ number, title: '調査' + number, assignees: [] }));
  const repository = { full_name: 'team/repo', default_branch: 'main' };
  const http = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', (url, options) => {
    if (String(url).startsWith('http://127.0.0.1:')) return http(url, options);
    if (String(url) === 'https://api.anthropic.com/v1/messages') {
      // 仕様・設計・規約の全根拠と観点1件を参照し、比較できる候補を返す。
      const sent = JSON.parse(options.body).messages[0].content;
      const rows = [...sent.matchAll(/"id":"(E\d+)","kind":"(\w+)"/g)];
      const view = rows.find(([, , kind]) => kind === 'viewpoint');
      const evidenceIds = rows
        .filter((row) => row[2] !== 'viewpoint' || row === view)
        .map(([, id]) => id);
      return reply({
        ...clear,
        candidates: clear.candidates.map((row) => ({ ...row, evidenceIds })),
      });
    }
    const { pathname } = new URL(url);
    if (pathname === '/repos/team/repo/issues') return Response.json(issues);
    if (pathname === '/repos/team/repo/pulls') return Response.json(pulls);
    if (/\/pulls\/\d+\/reviews$/.test(pathname)) return Response.json([]);
    if (pathname === '/user/installations/8/repositories')
      return Response.json({
        repositories: [5, 6].map((id) => ({
          ...repository,
          id,
          full_name: id === 5 ? 'team/repo' : 'team/other',
          updated_at: '2026-01-01T00:00:00Z',
        })),
      });
    return github.fetch(url, options);
  });
  let url;
  t.mock.method(console, 'log', (line) => {
    if (String(line).startsWith('Dashboard: ')) url = new URL(line.slice(11));
  });
  const srv = server(registry, 0);
  t.after(() => stopServer(srv));
  await once(srv, 'listening');
  const api = async (path, body) => {
    const response = await http(url.origin + '/api/' + path, {
      method: body ? 'POST' : 'GET',
      headers: {
        Origin: url.origin,
        Authorization: 'Bearer ' + url.hash.slice(1),
        'Content-Type': Buffer.isBuffer(body) ? 'application/octet-stream' : 'application/json',
      },
      body: body && (Buffer.isBuffer(body) ? body : JSON.stringify(body)),
    });
    const value = await response.json();
    assert.equal(response.status, 200, path + ' ' + value.error);
    return value;
  };
  const post = (path, body) => api(path, { projectId, ...body });

  const { cases } = await post('testing/generate', {
    changeId: 'CHANGE-0',
    designId: 'DESIGN-a',
    selectedItems: [{ checklistId: 'CHECKLIST-2', itemId: 'ITEM-20' }],
    scenarios: ['空欄の保存', '二重送信', '正常な保存'].map((title) => ({
      title,
      itemId: 'ITEM-20',
      precondition: '入力済み',
      steps: ['保存'],
      input: 1,
      expected: 1,
      kinds: ['unit'],
    })),
  });
  for (const actual of [2, 1, 2]) await post('testing/record', { caseId: cases[1].id, actual });
  const { targets } = await api('inspection?projectId=' + projectId);
  for (const [i, id] of ['CHANGE-0', 'CHANGE-1'].entries()) {
    const { id: inspectionId } = await post('inspection', {
      action: 'select',
      purpose: 'review',
      checklistId: 'CHECKLIST-1',
      targetId: id,
      targetHash: targets.find((row) => row.id === id).hash,
    });
    await post('inspection', {
      action: 'record',
      inspectionId,
      itemId: 'ITEM-10',
      status: i ? 'fail' : 'pass',
      location: '画面',
      reason: '表示あり',
    });
  }
  const { checks } = await api('security');
  const table = await post('security', {
    action: 'create',
    name: '保存の点検',
    items: Object.keys(checks),
  });
  for (const changeId of ['CHANGE-0', 'CHANGE-1'])
    await post('security', {
      action: 'inspect',
      tableId: table.id,
      changeId,
      blocks: [
        { path: 'app.js', startLine: 1, code: 'updateUser();' },
        { path: 'log.js', startLine: 9, code: 'console.log({token:"synthetic"});' },
      ],
    });
  for (const title of ['保存の失敗', '印刷の遅延'])
    await post('knowledge', {
      action: 'create',
      title,
      category: 'bug',
      cause: '条件の不足',
      solution: '確認を追加',
    });
  for (const [kind, ownerId] of [
    ['spec', 'SPEC-a'],
    ['inspection', 'CHECKLIST-0'],
    ['rule', 'RULE-0'],
  ])
    for (const name of ['資料1.md', '資料2.md'])
      await api(
        'attachments?' + new URLSearchParams({ projectId, kind, ownerId, action: 'upload', name }),
        Buffer.from('# 見出し\n\n本文\n'),
      );
  // 未ステージの変更があると影響分析の版が変わるため、Git の画面を確認する直前に加える。
  const edit = () => writeFileSync(join(repo, 'third.txt'), 'unstaged\n');
  return { url, registry, cases, edit, repo, aux };
}
