import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { openRegistry } from '../../app/storage/projects.mjs';
import { setup } from './review.mjs';
import { isolated, serve } from './sqlite.mjs';

// 複数案件は起動時の Git ルートを固定せず、画面の選択に従う。
export function reviewWorkspace(t, ...args) {
  const fixture = isolated(t, (test) => setup(test, ...args));
  const home = join(fixture.aux, 'home');
  mkdirSync(home);
  const registry = openRegistry(null, home);
  return {
    ...fixture,
    registry,
    launch: (repo) => serve(t, home, repo),
  };
}

export async function reviewPage(t, options) {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
  t.after(() => browser.close());
  return browser.newPage(options);
}

// SQLite は計画・工程・タスクの索引と計画からの関連を保存時に照合する。
export function taskRecords(tasks, plans = [{ id: 'PLAN-1', title: '計画', steps: [] }]) {
  const records = [...plans.flatMap((plan) => [plan, ...plan.steps]), ...tasks];
  return {
    plans,
    tasks,
    records: records.map(({ id, title, specIds = [] }) => ({ id, title, specIds })),
    links: tasks.map(({ planId, id }) => ({ fromId: planId, toId: id, relation: 'hasTask' })),
  };
}
