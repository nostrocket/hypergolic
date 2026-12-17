import test from 'node:test';
import assert from 'node:assert/strict';
import { capabilityCompatibility, reviewedCapabilityCompatibility, supportForDomain } from '../../src/runtime/support-report.ts';
import { NAP_CATALOGUE } from '../../src/runtime/nap-catalogue.ts';

test('published admission filters capabilities independently of catalogue status', () => {
  assert.deepEqual(capabilityCompatibility(['media', 'theme', 'fs', 'outbox', 'gamepad']).domains, ['fs', 'gamepad', 'media', 'outbox', 'theme']);
  assert.deepEqual(capabilityCompatibility(['media', 'theme', 'fs', 'outbox', 'gamepad']).unsupportedDomains, []);
  assert.equal(supportForDomain('fs').status, 'available');
  assert.equal(supportForDomain('media').status, 'available');
  assert.match(supportForDomain('media').detail, /napplet-owned playback and shell-owned HTTPS/);
  assert.equal(supportForDomain('resource').status, 'available');
  assert.equal(supportForDomain('shell').status, 'available');
  assert.equal(supportForDomain('storage').status, 'available');
  assert.equal(supportForDomain('outbox').status, 'available');
  assert.equal(supportForDomain('keys').status, 'available');
  assert.match(supportForDomain('keys').detail, /focused napplet/);
  assert.equal(supportForDomain('gamepad').status, 'available');
  assert.match(supportForDomain('outbox').detail, /Raw Relay operations require a separate grant/);
  assert.match(supportForDomain('relay').detail, /encrypt NIP-04 and NIP-44/);
  assert.match(supportForDomain('identity').detail, /hard blocks and received zap receipts need separate approval/i);
  assert.doesNotMatch(supportForDomain('identity').detail, /private bookmarks/i);
  assert.match(supportForDomain('lists').detail, /private event bookmarks also need Identity access/i);
  assert.match(supportForDomain('lists').detail, /mute lists, follow sets and starter packs/);
  assert.match(supportForDomain('common').detail, /960 KiB/);
  assert.match(supportForDomain('storage').detail, /512 KiB/);
  assert.match(supportForDomain('lists').detail, /add or remove batches of public napplet recommendations/);
  assert.match(supportForDomain('outbox').detail, /retry the same signed event/);
  assert.equal(new Set(NAP_CATALOGUE.map(row => row.domain)).size, NAP_CATALOGUE.length);
  assert(NAP_CATALOGUE.every(row => /^[a-f0-9]{40}$/.test(row.revision)));
});

test('support and request changes require a different remembered review', () => {
  const first = capabilityCompatibility(['fs', 'theme']);
  assert.equal(first.review, capabilityCompatibility(['theme', 'fs']).review);
  assert.notEqual(first.review, capabilityCompatibility(['theme', 'media']).review);
  assert.notEqual(first.review, reviewedCapabilityCompatibility(['fs', 'theme'], 'before-fs').review);
});

test('new list writes require a Lists grant alongside Relay and preserve the old grant on saved sessions',async()=>{
  const {publishedCapabilityCompatibility}=await import('../../src/napplets/first-open-consent.ts');
  assert.deepEqual(publishedCapabilityCompatibility(['relay'],['lists'],'before-lists').domains,['relay']);
  assert.deepEqual(publishedCapabilityCompatibility(['relay'],['lists']).domains,['lists','relay']);
  assert.deepEqual(publishedCapabilityCompatibility(['lists'],[]).unsupportedDomains,['lists']);
});
