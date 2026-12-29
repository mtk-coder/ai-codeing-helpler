import { existsSync } from 'node:fs';

// #41 の配信ファイルがないブランチだけで使用。実ナビの状態・失敗は上書きしない。
export async function setupAiNavigation(page) {
  if (existsSync(new URL('../../front/layouts/nav.js', import.meta.url))) return false;
  await page.route('**/shared/nav.js', (route) =>
    route.fulfill({
      contentType: 'text/javascript',
      body: `
      import {api} from '/static/api/client.js';
      const nav = document.getElementById('app-nav');
      nav.dataset.projectState = 'loading';
      api('/api/projects').then(({activeProjectId}) => {
        nav.dataset.projectState = 'ready';
        nav.dataset.activeProjectId = activeProjectId || '';
        nav.dispatchEvent(new Event('ach:project-state',{bubbles:true}));
      });
    `,
    }),
  );
  return true;
}
