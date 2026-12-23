import test from 'node:test';
import assert from 'node:assert/strict';
import {createElement} from 'react';
import {device, open} from '../../tests/review-screens/harness.mts';

const session = {epoch: 0, vault: {selectedPubkey: 'a'.repeat(64), revision: 1}};
const actions = (available: boolean) => ({
  async isBackupAvailable() { return available; }, cancelBackup() {}, endSettings() {}, async beginSettings() {}, async showBackup() {},
});
const Action = ({title, onPress}: {title: string; onPress(): void}) => createElement('Pressable', {onPress}, createElement('RCTText', null, title));
const props = (available: boolean) => ({actions: actions(available), session, npub: 'npub1test', reviewing: false,
  onReview() {}, onClose() {}, Action});

for (const [name, platform, advice] of [
  ['Android 10', {OS: 'android', Version: 29}, 'This phone needs Android 11 or later to back up an identity. Setting a screen lock will not change that.'],
  ['Android 11', {OS: 'android', Version: 30}, 'Set a screen lock or passcode in your device settings to back up an identity.'],
  ['iOS', {OS: 'ios', Version: '19.0'}, 'Set a screen lock or passcode in your device settings to back up an identity.'],
] as const) {
  test(`${name} without device authentication gets advice that can work`, async t => {
    Object.assign(device.platform, platform);
    t.after(() => { Object.assign(device.platform, {OS: 'android', Version: 36}); });
    const screen = await open(t, 'IdentityBackup', props(false));
    assert.ok(screen.text().includes(advice), screen.text());
    assert.deepEqual(screen.names(), []);
  });
}

test('a device that can authenticate offers the backup', async t => {
  const screen = await open(t, 'IdentityBackup', props(true));
  assert.deepEqual(screen.names(), ['Back up selected identity']);
});
