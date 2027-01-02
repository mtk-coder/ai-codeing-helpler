import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handle } from '../../../app/server/display-name.mjs';
import { readProjects } from '../../../app/storage/projects.mjs';
import { launch, setup } from '../../helpers/review.mjs';
import { context } from '../../../app/integrations/git.mjs';

test('表示名は案件がなくても読み書きでき、全案件で共通の欄に残る', async (t) => {
  const { repo } = setup(t);
  const { request, url } = await launch(t, repo);
  const post = (body) =>
    request('/api/display-name', {
      method: 'POST',
      headers: { Origin: url.origin, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  const get = async () => (await request('/api/display-name')).json();
  assert.deepEqual(await get(), { displayName: null, limit: 50 });
  assert.deepEqual(await (await post({ displayName: ' 田中 ' })).json(), {
    displayName: '田中',
    limit: 50,
  });
  assert.equal(readProjects(context(repo)).displayName, '田中');
  for (const bad of [
    {},
    { displayName: 1 },
    { displayName: 'a\nb' },
    { displayName: '佐藤', extra: 1 },
  ])
    assert.equal((await post(bad)).status, 409);
  assert.deepEqual(await get(), { displayName: '田中', limit: 50 });
  assert.equal((await (await post({ displayName: '' })).json()).displayName, null);
  assert.ok(!('displayName' in readProjects(context(repo))));
  assert.equal(
    handle({ method: 'GET', url: new URL('http://localhost/api/display-name/x') }),
    undefined,
  );
});
