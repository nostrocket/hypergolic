import test from 'node:test';
import assert from 'node:assert/strict';
import {device, open} from '../../tests/review-screens/harness.mts';

test('a damaged identity offers a restore and a report, and starts neither', async t => {
  let restores = 0;
  const screen = await open(t, 'IdentityRecovery', {code: 'CORRUPT_METADATA', restore: async () => { restores++; return false; }});
  assert.deepEqual(screen.names(), ['Restore from backup', 'Copy report']);
  assert.match(screen.text(), /stays on this device/);
  assert.equal(restores, 0);
  await screen.press('Restore from backup');
  assert.equal(restores, 1);
  assert.deepEqual(screen.names(), ['Restore from backup', 'Copy report']);
  assert.doesNotMatch(screen.text(), /was not restored/);
});

test('a restored identity keeps the wait on screen until the app opens', async t => {
  const screen = await open(t, 'IdentityRecovery', {restore: async () => true});
  await screen.press('Restore from backup');
  assert.deepEqual(screen.names(), []);
  assert.match(screen.text(), /Waiting for your backup/);
});

test('a restore that fails says so and can be tried again', async t => {
  const screen = await open(t, 'IdentityRecovery', {restore: async () => { throw Error('private native detail'); }});
  await screen.press('Restore from backup');
  assert.match(screen.text(), /Your identity was not restored, and nothing was changed/);
  assert.doesNotMatch(screen.text(), /private native detail/);
  assert.deepEqual(screen.names(), ['Restore from backup', 'Copy report']);
});

test('the report holds versions and an error code, and nothing about the identity', async t => {
  const copied: string[] = [];
  const screen = await open(t, 'IdentityRecovery', {code: 'RECOVERY_REQUIRED'});
  assert.deepEqual(screen.names(), ['Copy report']);
  assert.doesNotMatch(screen.text(), /backup/);
  await screen.press('Copy report');
  assert.deepEqual(screen.names(), ['Copy failed. Try again']);
  device.modules.HypergolicNappletHost = {copyDiagnostics: async (text: string) => { copied.push(text); }};
  await screen.press('Copy failed. Try again');
  assert.deepEqual(screen.names(), ['Report copied']);
  assert.deepEqual(copied, ['Hypergolic identity report\nApp: Unknown (Unknown)\nSystem: android 36\nProblem: RECOVERY_REQUIRED']);
});
