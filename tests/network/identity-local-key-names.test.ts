import assert from 'node:assert/strict';
import test from 'node:test';
import {createLocalKeyNames} from '../../src/identity/local-key-names.ts';
import type {VaultSnapshot} from '../../src/security/identity-vault-model.ts';

function fixture() {
  const records = new Map<string, string>();
  const storage = {
    async getAllKeysAsync() { return [...records.keys()]; },
    async getItemAsync(key: string) { return records.get(key) ?? null; },
    async setItemAsync(key: string, value: string) { records.set(key, value); },
    async removeItemAsync(key: string) { return records.delete(key); },
  };
  const first = 'a'.repeat(64), second = 'b'.repeat(64);
  const vault: VaultSnapshot = {
    vaultId: 'test-device-vault', revision: 1, selectedPubkey: first, pendingDeletion: null,
    identities: [first, second].map(pubkey => ({pubkey, addedAt: 1, origin: 'public', status: 'active'})),
  };
  return {storage, records, vault, second: {...vault, selectedPubkey: second}};
}
const active = () => {};
test('local key names follow the selected saved identity through rename, switch, cold start and clear', async () => {
  const {vault, second, storage, records} = fixture();
  const names = createLocalKeyNames(storage);
  await names.save(vault, '  Field\u202e key ', active);
  await names.save(second, 'Travel', active);
  assert.equal(names.selected(vault), 'Field key');
  assert.equal(names.selected(second), 'Travel');
  assert.equal(names.name(vault, second.selectedPubkey), 'Travel', 'every saved identity can be named, not only the selected one');
  assert.equal(names.name(vault, 'c'.repeat(64)), undefined);
  await names.save(vault, 'Personal', active);
  const cold = createLocalKeyNames(storage);
  await cold.reconcile(vault);
  assert.equal(cold.selected(vault), 'Personal');
  await cold.save(vault, '   ', active);
  assert.equal(cold.selected(vault), undefined);
  assert.equal(records.size, 1);
  assert.equal(cold.selected(second), 'Travel');
});

test('reconciliation removes deleted records and a reimport of the same key starts unnamed', async () => {
  const {vault, second, storage, records} = fixture();
  const names = createLocalKeyNames(storage);
  await names.save(vault, 'First', active);
  await names.save(second, 'Second', active);
  const onlySecond = {...second, identities: second.identities.filter(i => i.pubkey === second.selectedPubkey)};
  await names.reconcile(onlySecond);
  assert.equal(names.selected(vault), undefined);
  assert.deepEqual([...records.values()], ['Second']);
  const reimported = {...vault, identities: vault.identities.map(i => ({...i, addedAt: 2}))};
  assert.equal(names.selected(reimported), undefined);
  await names.reconcile({...vault, vaultId: 'new-device-vault'});
  assert.equal(records.size, 0);
});

test('a queued save rechecks the owner and a failed storage write leaves the current label intact', async () => {
  const {vault, storage, records} = fixture();
  const names = createLocalKeyNames(storage);
  await names.save(vault, 'Original', active);
  const stale = names.save(vault, 'Stale', () => {throw Error('Owner changed');});
  await assert.rejects(stale);
  storage.setItemAsync = async () => { throw Error('Disk unavailable'); };
  await assert.rejects(names.save(vault, 'Lost', active));
  assert.equal(names.selected(vault), 'Original');
  assert.deepEqual([...records.values()], ['Original']);
});

test('an identity restored after vault damage keeps its name, and other old records go', async () => {
  const {vault, second, storage, records} = fixture();
  const names = createLocalKeyNames(storage);
  await names.save(vault, 'First', active);
  await names.save(second, 'Second', active);
  const restored = {...vault, vaultId: 'restored-vault', identities: vault.identities
    .filter(identity => identity.pubkey === vault.selectedPubkey).map(identity => ({...identity, addedAt: 9}))};
  await names.reconcile(restored, true);
  assert.equal(names.selected(restored), 'First');
  assert.deepEqual([...records.values()], ['First']);
});
