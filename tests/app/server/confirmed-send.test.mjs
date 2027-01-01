import { test } from 'node:test';
import assert from 'node:assert/strict';
import { confirmedSend } from '../../../app/server/confirmed-send.mjs';
import { reviewCautions } from '../../../app/core/secret-text.mjs';
import { setup } from '../../helpers/review.mjs';
import { reply } from '../../helpers/ai-provider.mjs';
import { useKey } from '../../helpers/conflicts.mjs';

test('確認番号は一度だけ有効で、内容の変更・未承認・大きすぎる送信を止める', async (t) => {
  const { repo, aux } = setup(t);
  useKey(t, 'synthetic-confirm-only');
  const session = {};
  let text = '本文';
  let sent = 0;
  const call = (body) =>
    confirmedSend(
      {
        c: { root: repo, dir: aux },
        body: { provider: 'Claude', ...body },
        session,
        purpose: 'test',
        prepare: () => ({
          message: { model: 'mock', max_tokens: 10, system: '', messages: [{ role: 'user', content: text }] },
          review: reviewCautions([['本文', text]]),
        }),
        validate: (raw) => raw,
        tooLarge: '大きすぎます',
        failed: '失敗。',
        guidance: {},
      },
      { request: async () => (sent++, reply({ ok: true })) },
    );
  const confirm = async () => (await call({ action: 'preview' })).preview.confirmation;
  const send = (confirmation, more) => call({ action: 'send', approved: true, confirmation, ...more });
  const first = await confirm();
  assert.equal((await send(first)).text, '{"ok":true}');
  await assert.rejects(send(first), /もう一度送信内容を確認/);
  await assert.rejects(send(await confirm(), { approved: false }), /承認が必要/);
  const old = await confirm();
  text = '変更後';
  await assert.rejects(send(old), /もう一度送信内容を確認/);
  text = 'x'.repeat(130 * 1024);
  await assert.rejects(confirm(), /大きすぎます/);
  await assert.rejects(call({ action: 'preview', provider: 'Other' }));
  assert.equal(sent, 1);
});
