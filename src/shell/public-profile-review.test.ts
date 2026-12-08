import test from 'node:test';
import assert from 'node:assert/strict';
import {publicProfileRows} from './public-profile-review.ts';

test('public profile rows describe the proposed replacement without inferring a previous value or signer', () => {
  assert.deepEqual(publicProfileRows('{"display_name":"New name","about":"An evening walk."}'), [
    {label: 'Display name', value: 'New name'}, {label: 'About', value: 'An evening walk.'},
  ]);
  assert.deepEqual(publicProfileRows('{}'), []);
});

test('ambiguous, unknown or long metadata remains available as exact raw content', () => {
  for (const raw of ['[]', 'broken', '{"name":"one","name":"two"}', '{"custom":"preserve"}',
    '{"name":null}', '{"name":" "}', '{"__proto__":"something"}', JSON.stringify({name:'a'.repeat(513)}),
    JSON.stringify({about:'line one\nline two'})]) {
    assert.equal(publicProfileRows(raw), null);
  }
});
