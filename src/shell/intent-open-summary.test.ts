import assert from 'node:assert/strict';
import test from 'node:test';
import {profileToOpen, singlePublicKeyToOpen} from './intent-open-summary.ts';

test('describe only a complete single-key foreground open', () => {
  const pubkey = 'ab'.repeat(32);
  assert.equal(singlePublicKeyToOpen({action: 'open', payload: {pubkey}}), pubkey);
  for (const payload of [null, [], {pubkey, text: 'extra'}, {pubkey: 'invalid'}, {key: pubkey}]) {
    assert.equal(singlePublicKeyToOpen({action: 'open', payload}), null);
  }
  assert.equal(singlePublicKeyToOpen({action: 'publish', payload: {pubkey}}), null);
  assert.equal(singlePublicKeyToOpen({action: 'open', payload: {pubkey}, behavior: {focus: false}}), null);
});

test('resolve a person only for the exact foreground profile convention and one public key', () => {
  const pubkey = 'ab'.repeat(32);
  const route = {archetype: 'profile', action: 'open', convention: 'napplet:profile/open', payload: {pubkey}};
  assert.equal(profileToOpen(route), pubkey);
  for (const changed of [{archetype: 'contacts'}, {action: 'show'}, {convention: 'napplet:contact/open'},
    {payload: {pubkey, name: 'Supplied by sender'}}, {behavior: {focus: false}}]) {
    assert.equal(profileToOpen({...route, ...changed}), null);
  }
});
