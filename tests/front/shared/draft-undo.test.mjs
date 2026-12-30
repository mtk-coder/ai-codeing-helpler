import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

test('離れた編集だけを保持し、同じ箇所や曖昧な復元は一括拒否', async (t) => {
  const hooks = registerHooks({
    resolve(spec, ctx, next) {
      return next(
        spec === '/static/api/client.js'
          ? new URL('../../../front/api/client.js', import.meta.url).href
          : spec,
        ctx,
      );
    },
  });
  globalThis.location = { hash: '#sample' };
  t.after(() => {
    hooks.deregister();
    delete globalThis.location;
  });
  const { followEdit, restore } = await import('../../../front/shared/draft-undo.js');
  const long = 'あ'.repeat(4096);
  const range = [{ start: 0, before: '旧', after: long }];
  assert.equal(restore(long + 'あ', range), null);
  assert.equal(restore(long + 'い' + long.slice(1), range), '旧い' + long.slice(1));
  const changes = [
    { start: 0, before: '旧甲', after: '甲' },
    { start: 2, before: '旧乙', after: '乙' },
  ];
  assert.equal(followEdit('甲と乙', '頭甲と乙', changes), true);
  assert.equal(followEdit('頭甲と乙', '頭甲と乙末尾', changes), true);
  assert.equal(followEdit('頭甲と乙末尾', '頭甲または乙末尾', changes), true);
  assert.equal(restore('頭甲または乙末尾', changes), '頭旧甲または旧乙末尾');
  assert.equal(restore('頭甲または乙末尾乙', changes), null);
  assert.equal(restore('頭甲または丙末尾', changes), null);
  assert.equal(followEdit('頭甲または乙末尾', '頭甲または丙末尾', changes), false);
});
