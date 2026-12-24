import test from 'node:test';
import assert from 'node:assert/strict';
import {createElement} from 'react';
import {device, open} from '../../tests/review-screens/harness.mts';

const pubkey = 'a'.repeat(64);
const session = {epoch: 0, vault: {selectedPubkey: pubkey, revision: 1}};
const Action = ({title, onPress}: {title: string; onPress(): void}) => createElement('Pressable', {onPress}, createElement('RCTText', null, title));

function rig(over: Record<string, unknown> = {}) {
  const calls: string[] = [];
  const record = (name: string, result?: unknown) => async (value?: unknown) => {
    calls.push(typeof value === 'string' ? `${name}:${value}` : name); return result;
  };
  const actions = {
    isBackupAvailable: async () => true, cancelBackup() { calls.push('cancel'); }, endSettings() { calls.push('end'); },
    beginSettings: record('begin'), confirmDevice: record('confirm', true), showBackup: record('show'),
    createEncryptedBackup: record('encrypt', true), deliverEncryptedBackup: record('deliver', true), ...over,
  };
  const props = {actions, session, npub: 'npub1test', reviewing: true, onReview() {}, onClose() { calls.push('closed'); }, Action};
  return {calls, props};
}

for (const [name, platform] of [
  ['Android 8', {OS: 'android', Version: 26}], ['Android 16', {OS: 'android', Version: 36}], ['iOS', {OS: 'ios', Version: '19.0'}],
] as const) {
  test(`${name} without a screen lock is told to set one`, async t => {
    Object.assign(device.platform, platform);
    t.after(() => { Object.assign(device.platform, {OS: 'android', Version: 36}); });
    const {props} = rig({isBackupAvailable: async () => false});
    const screen = await open(t, 'IdentityBackup', {...props, reviewing: false});
    assert.ok(screen.text().includes('Set a screen lock or passcode in your device settings to back up an identity.'), screen.text());
    assert.deepEqual(screen.names(), []);
  });
}

test('a device that can authenticate offers the backup', async t => {
  const screen = await open(t, 'IdentityBackup', {...rig().props, reviewing: false});
  assert.deepEqual(screen.names(), ['Back up selected identity']);
});

test('an encrypted backup is confirmed first, then can be saved, shared and copied before Done', async t => {
  const {calls, props} = rig();
  const screen = await open(t, 'IdentityBackup', props);
  assert.match(screen.text(), /A forgotten password cannot be recovered/);
  await screen.press('Create encrypted backup');
  assert.deepEqual(calls.splice(0), ['confirm:backup', 'begin', 'encrypt']);
  assert.match(screen.text(), /you need both this backup and its password/);
  assert.match(screen.text(), /Do not post the backup publicly/);
  for (const [button, method, notice] of [['Save file', 'save', 'Backup file saved.'], ['Share', 'share', 'Backup shared.'], ['Copy text', 'copy', 'Backup copied.']]) {
    await screen.press(button!);
    assert.deepEqual(calls.splice(0), [`deliver:${method}`]);
    assert.ok(screen.text().includes(notice!), screen.text());
  }
  await screen.press('Done');
  assert.deepEqual(calls, ['cancel', 'end', 'closed']);
});

test('closing the file picker says nothing was saved, and a failure keeps the backup ready', async t => {
  let answer: () => Promise<boolean> = async () => false;
  const {props} = rig({deliverEncryptedBackup: () => answer()});
  const screen = await open(t, 'IdentityBackup', props);
  await screen.press('Create encrypted backup');
  await screen.press('Save file');
  assert.doesNotMatch(screen.text(), /saved\./);
  answer = async () => { throw new Error('No space'); };
  await screen.press('Save file');
  assert.match(screen.text(), /still ready/);
  assert.equal(screen.disabled('Save file'), false);
});

test('cancelling the password returns to the choice without an error', async t => {
  const screen = await open(t, 'IdentityBackup', rig({createEncryptedBackup: async () => false}).props);
  await screen.press('Create encrypted backup');
  assert.ok(screen.names().includes('Create encrypted backup'));
  assert.doesNotMatch(screen.text(), /not completed/);
});

test('a refused screen lock reads no key', async t => {
  const {calls, props} = rig({confirmDevice: async () => false});
  const screen = await open(t, 'IdentityBackup', props);
  await screen.press('Show private key');
  assert.deepEqual(calls, []);
  assert.match(screen.text(), /Backup was not completed/);
});

test('the private key is an advanced option, and only counts as a backup once it is written down', async t => {
  for (const [answer, recorded] of [['I wrote it down', true], ['Not yet', false]] as const) {
    let written = 0;
    const {calls, props} = rig({confirmWrittenBackup() { written++; }});
    const screen = await open(t, 'IdentityBackup', props);
    await screen.press('Show private key');
    assert.deepEqual(calls.splice(0), ['confirm:backup', 'begin', 'show', 'end']);
    assert.match(screen.text(), /Did you write down the private key/);
    assert.equal(written, 0);
    await screen.press(answer);
    assert.equal(written, recorded ? 1 : 0);
    assert.ok(calls.includes('closed'));
  }
});

test('a review opened from Home explains a missing screen lock', async t => {
  const screen = await open(t, 'IdentityBackup', rig({isBackupAvailable: async () => false}).props);
  assert.match(screen.text(), /Set a screen lock or passcode/);
  assert.deepEqual(screen.names(), ['Cancel']);
});

test('leaving the app during a review reads the signing methods only after returning', async t => {
  const {props} = rig();
  const screen = await open(t, 'IdentityBackup', props);
  let reads = 0;
  const transition = {cancelRemotePreparation() {}, async getSigningMethods() {
    reads++;
    if (appState !== 'active') throw new Error('Native storage refuses reads in the background');
    return {selectedMethod: 'local', methods: [{kind: 'local'}]};
  }};
  let appState: 'active' | 'background' = 'active';
  const move = (next: typeof appState) => screen.act(() => { appState = next; device.setAppState(next); });
  await move('background');
  await screen.replace('SignerSettings', {transition, session, actions: props.actions, format: () => 'npub1test', onBackup() {}, onCloseBackup() {}});
  assert.equal(reads, 0);
  await move('active');
  assert.equal(reads, 1);
  assert.ok(screen.names().includes('Back up selected identity'), screen.text());
  await move('background');
  await move('active');
  assert.equal(reads, 1);
});
