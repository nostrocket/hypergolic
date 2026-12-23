import test from 'node:test';
import assert from 'node:assert/strict';
import {device, open} from '../../tests/review-screens/harness.mts';
import {VaultError} from '../security/identity-vault-model.ts';
import {createBackupReminders} from '../identity/backup-reminders.ts';
import type {VaultSnapshot} from '../security/identity-vault-model.ts';

const choices = ['Create a new identity', 'I have a key', 'Use a signer app'];
function rig(answer: () => Promise<boolean> = async () => true) {
  const calls: string[] = [];
  const way = (name: string) => () => { calls.push(name); return answer(); };
  return {calls, setup: {create: way('create'), importKey: way('import'), connectRemote: way('remote'), connectAndroid: way('android'), cancel() { calls.push('cancel'); }}};
}

test('a new installation offers three choices and starts none of them', async t => {
  const {calls, setup} = rig();
  const screen = await open(t, 'FirstRun', {setup});
  assert.deepEqual(screen.names(), choices);
  assert.deepEqual(calls, []);
});

test('creating an identity hides the choices until the app opens', async t => {
  const {calls, setup} = rig();
  const screen = await open(t, 'FirstRun', {setup});
  await screen.press('Create a new identity');
  assert.deepEqual(calls, ['create']);
  assert.deepEqual(screen.names(), []);
  assert.match(screen.text(), /Creating your identity/);
});

test('backing out of the key panel returns to the choices without an error', async t => {
  const {calls, setup} = rig(async () => false);
  const screen = await open(t, 'FirstRun', {setup});
  await screen.press('I have a key');
  assert.deepEqual(calls, ['import']);
  assert.deepEqual(screen.names(), choices);
  assert.doesNotMatch(screen.text(), /did not finish/);
});

test('Android offers a signer app on the phone or a remote signer', async t => {
  let finish!: (stored: boolean) => void;
  const {calls, setup} = rig(() => new Promise(resolve => { finish = resolve; }));
  const screen = await open(t, 'FirstRun', {setup});
  await screen.press('Use a signer app');
  assert.deepEqual(screen.names(), ['Signer app on this phone', 'Remote signer', 'Back']);
  await screen.press('Back');
  assert.deepEqual(screen.names(), choices);
  await screen.press('Use a signer app');
  await screen.press('Signer app on this phone');
  assert.deepEqual(screen.names(), ['Cancel']);
  await screen.press('Cancel');
  assert.deepEqual(calls, ['android', 'cancel']);
  await screen.act(() => finish(false));
  assert.deepEqual(screen.names(), ['Signer app on this phone', 'Remote signer', 'Back']);
});

test('iPhone goes straight to the remote signer', async t => {
  Object.assign(device.platform, {OS: 'ios', Version: '19.0'});
  t.after(() => { Object.assign(device.platform, {OS: 'android', Version: 36}); });
  const {calls, setup} = rig(async () => { throw new VaultError('SIGNER_REJECTED'); });
  const screen = await open(t, 'FirstRun', {setup});
  await screen.press('Use a signer app');
  assert.deepEqual(calls, ['remote']);
  assert.match(screen.text(), /Your signer declined this request/);
  assert.deepEqual(screen.names(), choices);
});

const [local, remote] = ['a'.repeat(64), 'b'.repeat(64)];
const vaultOf = (selectedPubkey: string, origin: 'generated' | 'imported' = 'generated'): VaultSnapshot => ({
  vaultId: 'vault-for-reminders', revision: 1, selectedPubkey, pendingDeletion: null,
  identities: [{pubkey: local, addedAt: 1, origin, status: 'active'}, {pubkey: remote, addedAt: 2, origin: 'connected', status: 'active'}]});
function storage() {
  const rows = new Map<string, string>();
  return {rows, port: {
    getItemAsync: async (key: string) => rows.get(key) ?? null, setItemAsync: async (key: string, value: string) => { rows.set(key, value); },
    removeItemAsync: async (key: string) => rows.delete(key), getAllKeysAsync: async () => [...rows.keys()],
  }};
}

test('Home says "Not backed up" after the first post, until a backup is made', async t => {
  const {port} = storage(), reminders = createBackupReminders(port);
  reminders.bind(() => ({vault: vaultOf(local), signsLocally: true}));
  let opened = 0;
  const screen = await open(t, 'BackupReminder', {reminders, disabled: false, onBackup() { opened++; }});
  assert.deepEqual(screen.names(), []);
  await screen.act(() => reminders.published(remote));
  assert.deepEqual(screen.names(), []);
  await screen.act(() => reminders.published(local));
  await screen.press('Not backed up. Back up this identity');
  assert.equal(opened, 1);
  await screen.act(() => reminders.backedUp());
  assert.deepEqual(screen.names(), []);
  await screen.act(() => reminders.published(local));
  assert.deepEqual(screen.names(), []);
});

test('signer, read-only and imported identities never get a reminder', async () => {
  for (const account of [
    {vault: vaultOf(remote), signsLocally: false}, {vault: vaultOf(local), signsLocally: false},
    {vault: vaultOf(local, 'imported'), signsLocally: true},
  ]) {
    const {rows, port} = storage(), reminders = createBackupReminders(port);
    reminders.bind(() => account);
    await reminders.published(account.vault.selectedPubkey);
    assert.equal(reminders.due(), false);
    assert.equal(rows.size, 0);
  }
});

test('a reminder survives a restart, hides while a signer is used and ends with the identity', async () => {
  const {rows, port} = storage(), before = createBackupReminders(port);
  before.bind(() => ({vault: vaultOf(local), signsLocally: true}));
  await before.published(local);
  const reopened = createBackupReminders(port);
  let signsLocally = true;
  reopened.bind(() => ({vault: vaultOf(local), signsLocally}));
  await reopened.reconcile(vaultOf(local));
  assert.equal(reopened.due(), true);
  signsLocally = false;
  assert.equal(reopened.due(), false);
  const without = {...vaultOf(remote), identities: vaultOf(remote).identities.slice(1)};
  await reopened.reconcile(without);
  assert.equal(rows.size, 0);
});
