import test from 'node:test';
import assert from 'node:assert/strict';
import { handle } from '../../../app/server/consistency.mjs';

const request = {
  method: 'POST',
  url: new URL('http://localhost/api/consistency'),
  body: { specId: 's' },
};
const load = () => ({
  activeProjectId: 'p',
  projects: [
    { id: 'p', documents: [{ id: 's', type: 'SPEC' }] },
    { id: 'q', documents: [] },
  ],
});

test('担当外のリクエストでは保存先を開かない', async () => {
  assert.equal(await handle({ ...request, method: 'GET' }), undefined);
  assert.equal(await handle({ ...request, url: new URL('http://localhost/') }), undefined);
});

test('選択中または明示したプロジェクトだけで検索する', async () => {
  assert.equal((await handle(request, load)).projectId, 'p');
  await assert.rejects(
    handle({ ...request, body: { projectId: 'q', specId: 's' } }, load),
    /仕様書/,
  );
  await assert.rejects(handle({ ...request, body: { projectId: 'x' } }, load), /プロジェクト/);
});
