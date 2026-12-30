import { createInterface } from 'node:readline';
import { existingRegistry } from './storage/sqlite.mjs';
import { readProjects } from './storage/projects.mjs';
import { catalog } from './services/review/tools.mjs';
import { callTool } from './services/ai-rules/chat.mjs';

function start() {
  const [projectId, taskId, resultId] = process.argv.slice(2);
  if (!projectId || !taskId || !resultId || process.argv.length !== 5) throw Error();
  const c = existingRegistry();
  const initial = readProjects(c);
  if (initial.activeProjectId !== projectId) throw Error();
  const scope = { projectId, taskId, resultId, selectionRevision: initial.selectionRevision };
  const versions = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
  let initialized = false;
  function request({ method, params }) {
    if (method === 'initialize') {
      initialized = true;
      return {
        protocolVersion: versions.includes(params?.protocolVersion)
          ? params.protocolVersion
          : versions[0],
        capabilities: { tools: {} },
        serverInfo: { name: 'implementation-checks', version: '1.0.0' },
      };
    }
    if (!initialized) throw Error();
    if (method === 'ping') return {};
    if (method === 'tools/list')
      return {
        tools: catalog.map(({ name, description, inputSchema, outputSchema }) => ({
          name,
          description,
          inputSchema,
          outputSchema,
        })),
      };
    if (method !== 'tools/call') throw Error();
    try {
      const output = callTool(readProjects(c), params.name, params.arguments, scope);
      return {
        structuredContent: output,
        content: [{ type: 'text', text: JSON.stringify(output) }],
      };
    } catch {
      return {
        isError: true,
        content: [{ type: 'text', text: '対象・根拠・結果または Tool設定を確認してください。' }],
      };
    }
  }
  const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
  input.on('line', (line) => {
    let id = null,
      response;
    try {
      if (Buffer.byteLength(line) > 16384) throw Error();
      const msg = JSON.parse(line);
      if (msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') throw Error();
      if (!Object.hasOwn(msg, 'id')) return;
      if (!Number.isSafeInteger(msg.id) && typeof msg.id !== 'string') throw Error();
      id = msg.id;
      response = { result: request(msg) };
    } catch {
      response = { error: { code: -32600, message: 'Invalid request' } };
    }
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, ...response }) + '\n');
  });
}
try {
  start();
} catch {
  console.error('登録簿と対象 ID を確認してください。');
  process.exitCode = 1;
}
