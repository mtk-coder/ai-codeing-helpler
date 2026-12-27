import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseJSON } from '../../../app/core/json.mjs';

test('parseJSON removes a leading BOM without changing string values', () => {
  assert.deepEqual(parseJSON('\uFEFF{"text":"a\uFEFFb"}'), {text:'a\uFEFFb'});
  assert.deepEqual(parseJSON('[1,2]'), [1,2]);
  assert.throws(() => parseJSON('{"broken":}'), SyntaxError);
});
