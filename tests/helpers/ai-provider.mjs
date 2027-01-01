import { setup, git } from './review.mjs';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { context, snapshot } from '../../app/integrations/git.mjs';
import { updateProjects } from '../../app/storage/projects.mjs';

export const answer = {
  patch:
    'diff --git a/note.txt b/note.txt\n--- a/note.txt\n+++ b/note.txt\n@@ -1 +1 @@\n-initial\n+updated\n',
  blocks: [{ reason: '変更 <img src=x>' }],
};
// 実際の応答では、text の前に本文が空の思考ブロックが付くことがある。
export const thinking = { type: 'thinking', thinking: '', signature: 'synthetic' };
export function envelope(content, stop_reason = 'end_turn') {
  return Response.json({ type: 'message', role: 'assistant', stop_reason, content });
}
export function reply(value = answer) {
  return Response.json({
    type: 'message',
    role: 'assistant',
    stop_reason: 'end_turn',
    content: [{ type: 'text', text: JSON.stringify(value) }],
  });
}

export function fixture(t, initial, target = 'note.txt') {
  const { repo, file } = setup(t, target, initial);
  for (const [path, text] of Object.entries({
    'blocked.txt': 'excluded',
    '.env': 'hidden',
    'local.txt': 'other',
    'config.txt': 'password=hidden',
    'binary.txt': '\0',
  })) {
    writeFileSync(join(repo, path), text);
    git(repo, 'add', '-f', path);
  }
  const c = context(repo);
  const task = { id: 'TASK-a', title: '編集', specIds: [], stepId: null };
  const rule = { id: 'RULE-a', title: '規約', text: '短くする' };
  const template = { id: 'TEMPLATE-a', title: '雛形', text: '日本語で' };
  const analysis = {
    id: 'IMPACT-a',
    stepId: null,
    root: c.root,
    base: snapshot(c),
    direct: [target, 'blocked.txt', '.env', 'config.txt', 'binary.txt'].map((file) => ({
      file,
    })),
  };
  const project = {
    id: 'PROJECT-a',
    name: 'テスト',
    directory: repo,
    records: [task, rule, template],
    tasks: [{ ...task, dependsOn: [] }],
    links: [],
    aiRules: { rules: [rule], templates: [template], instructions: [] },
    impacts: { [task.id]: analysis },
  };
  updateProjects(c, (db) => {
    db.activeProjectId = project.id;
    db.projects.push(project, {
      id: 'PROJECT-b',
      records: [],
      links: [],
      name: '別件',
      directory: repo,
    });
  });
  const policy = {
    allowedPaths: [target, 'local.txt', 'blocked.txt', '.env', 'config.txt', 'binary.txt'],
    deniedPaths: ['BLOCKED.txt'],
    maxFiles: 2,
    maxLines: 12,
  };
  const input = {
    taskId: task.id,
    projectId: project.id,
    ruleIds: [rule.id],
    templateId: template.id,
    ai: 'Claude',
    request: '変更',
    policy,
  };
  return { project, analysis, c, file, input };
}
