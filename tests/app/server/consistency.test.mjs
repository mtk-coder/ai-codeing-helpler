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

test('期待対象が指定された場合のみ選択中の対象と読取先の両方を照合する', async () => {
  const post = (body, activeProjectId = 'p') =>
    handle({ ...request, body: { specId: 's', ...body } }, () => ({ ...load(), activeProjectId }));
  assert.equal((await post({ projectId: 'p' }, 'q')).projectId, 'p');
  assert.equal((await post({ projectId: 'p', expectedProjectId: 'p' })).projectId, 'p');
  assert.equal((await post({ expectedProjectId: 'p' })).projectId, 'p');
  for (const active of ['q', null]) {
    await assert.rejects(post({ projectId: 'p', expectedProjectId: 'p' }, active), /作業対象/);
  }
  await assert.rejects(post({ projectId: 'p', expectedProjectId: 'q' }, 'q'), /作業対象/);
  await assert.rejects(post({ expectedProjectId: null }), /作業対象/);
});

test('選択中または明示したプロジェクトだけで検索する', async () => {
  assert.equal((await handle(request, load)).projectId, 'p');
  await assert.rejects(
    handle({ ...request, body: { projectId: 'q', specId: 's' } }, load),
    /仕様書/,
  );
  await assert.rejects(handle({ ...request, body: { projectId: 'x' } }, load), /プロジェクト/);
});
