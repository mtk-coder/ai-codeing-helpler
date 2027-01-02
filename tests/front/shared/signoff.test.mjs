import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { signedList, signedText, signerNote } from '../../../front/shared/signoff.js';

const at = '2027-01-02T03:04:05.000Z';

test('名前なし・名前の記録なし・日時の記録なしを区別し、推測で埋めない', () => {
  const time = new Date(at).toLocaleString('ja-JP');
  assert.equal(signedText({ at, name: '田中' }), time + ' ・ 名前 田中');
  assert.equal(signedText({ at, name: null }), time + ' ・ 名前なし');
  assert.equal(signedText({ at }), time + ' ・ 名前の記録なし');
  assert.equal(signedText({ name: '田中' }), '日時の記録なし ・ 名前 田中');
  for (const row of [undefined, null, {}, { at: null }, { at: 'x' }, { at: 1, name: 2 }])
    assert.equal(signedText(row), '日時・名前の記録なし');
});

test('記録する名前が自己申告であることと変更先を示し、値をHTMLとして扱わない', () => {
  const doc = new JSDOM('', { url: 'http://localhost/review#sample' }).window.document;
  const named = signerNote(doc, '<img>');
  assert.match(named.textContent, /「<img>」の名前で記録します.*自己申告.*本人確認はしていません/);
  assert.equal(named.querySelector('img'), null);
  assert.equal(named.querySelector('a').getAttribute('href'), '/settings?view=profile#sample');
  assert.match(signerNote(doc, null).textContent, /名前なしで記録します.*表示名を設定する/);
  const list = signedList(doc, 'これまでの確認', ['<b>', '二']);
  assert.equal(list.open, false);
  assert.equal(list.querySelector('summary').textContent, 'これまでの確認 2件');
  assert.deepEqual(
    [...list.querySelectorAll('li')].map((li) => li.textContent),
    ['<b>', '二'],
  );
});
