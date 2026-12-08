import assert from 'node:assert/strict';
import test from 'node:test';
import {singlePublicKeyToOpen} from './intent-open-summary.ts';

test('describe only a complete single-key foreground open', () => {
  const pubkey = 'ab'.repeat(32);
  assert.equal(singlePublicKeyToOpen({action: 'open', payload: {pubkey}}), pubkey);
  for (const payload of [null, [], {pubkey, text: 'extra'}, {pubkey: 'invalid'}, {key: pubkey}]) {
    assert.equal(singlePublicKeyToOpen({action: 'open', payload}), null);
  }
  assert.equal(singlePublicKeyToOpen({action: 'publish', payload: {pubkey}}), null);
  assert.equal(singlePublicKeyToOpen({action: 'open', payload: {pubkey}, behavior: {focus: false}}), null);
});
