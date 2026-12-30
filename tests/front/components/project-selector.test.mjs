import { test } from 'node:test';
import assert from 'node:assert/strict';
import { navigationPage, root } from '../../helpers/front.mjs';

test('登録後に選択と名前を安全に反映する', async (t) => {
  const document = navigationPage(t, '<select id="app-project"></select><span id="app-project-status"></span>');
  const { fetchProjects, showProjects } = await import(
    new URL('components/project-selector.js', root)
  );
  showProjects(await fetchProjects());
  const select = document.querySelector('select');
  assert.ok(select.disabled);
  showProjects({ projects: [{ id: 'x', name: '<b>', directory: '/tmp' }], activeProjectId: 'x' });
  assert.equal(select.value, 'x');
  assert.equal(select.disabled, false);
  assert.equal(select.textContent, '<b> — /tmp');
});
