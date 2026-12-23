import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {installWithSettings, settingsOffer} from '../../src/napplets/settings-carry.ts';
import type {VerifiedNappletManifest} from '../../src/napplets/verified-artifact.ts';
import {openConfigStore, type ConfigRecord} from '../../src/presentation/config-store.ts';
import type {NappletDescriptor} from '../../src/shell/workspace.ts';
import {ShellStorageError} from '../../src/storage/ports.ts';

const user = '01'.repeat(32), publisher = '02'.repeat(32), appId = 'settings-test';
const from = '03'.repeat(32), target = '04'.repeat(32);
const TOKEN = '["token"]', PASSWORD = '["mail","password"]';
const saved: ConfigRecord = {format: 1, ordinary: {theme: 'light'}, secrets: {[TOKEN]: 'public-test-token', [PASSWORD]: 'public-test-password'}};
const empty = {format: 1, ordinary: {}, secrets: {}};
const next: NappletDescriptor = {id: 'next', title: 'Notes', publisher, appId, version: target, source: 'published', eventId: '05'.repeat(32)};
const manifest = (version: string, domains = ['config'], optionalDomains: string[] = []) =>
  ({aggregateHash: version, requiredDomains: domains, optionalDomains}) as unknown as VerifiedNappletManifest;
const at = (version: string, patch = {}) => ({user, publisher, appId, version, instanceId: 'any', assertActive() {}, ...patch});

async function setup() {
  const records = new Map<string, string>(), fault = {read: false, write: false, remove: false};
  const failing = (kind: keyof typeof fault) => { if (fault[kind]) throw new Error('Native failure'); };
  const store = await openConfigStore({
    isAvailableAsync: async () => true,
    getItemAsync: async key => { failing('read'); return records.get(key) ?? null; },
    setItemAsync: async (key, value) => { failing('write'); records.set(key, value); },
    deleteItemAsync: async key => { failing('remove'); records.delete(key); },
  }, async text => createHash('sha256').update(text).digest('hex'), 6);
  await store.change(at(from), () => saved);
  const install = (secrets: readonly string[], commit: () => Promise<void> = async () => {}, assertActive = () => {}) =>
    installWithSettings({store, carry: {secrets}, from, user, next, assertActive}, commit);
  return {store, records, fault, install};
}

test('an update carries ordinary settings, drops secrets that were not chosen and deletes the old copy', async () => {
  const {store, records, install} = await setup();
  await install([]);
  assert.deepEqual(await store.read(at(target)), {...saved, secrets: {}});
  assert.deepEqual(await store.read(at(from)), empty);
  assert.equal(records.size, 1);
  assert.ok(![...records.values()].some(value => value.includes('public-test')));
});

test('chosen secrets go to the same napplet and identity only', async () => {
  const {store, install} = await setup();
  await install([TOKEN, '["never-saved"]']);
  assert.deepEqual((await store.read(at(target))).secrets, {[TOKEN]: 'public-test-token'});
  for (const patch of [{user: '06'.repeat(32)}, {publisher: '07'.repeat(32)}, {appId: 'other'}])
    assert.deepEqual(await store.read(at(target, patch)), empty);
});

test('updating back to a version with its own settings uses the current ones and keeps its secrets', async () => {
  const {store, install} = await setup();
  await store.change(at(target), () => ({format: 1, ordinary: {theme: 'dark', old: true}, secrets: {[PASSWORD]: 'public-older-password'}}));
  await install([TOKEN]);
  assert.deepEqual(await store.read(at(target)), {...saved, secrets: {[TOKEN]: 'public-test-token', [PASSWORD]: 'public-older-password'}});
});

test('a failed update leaves both versions as they were, and a retry succeeds', async () => {
  const {store, fault, install} = await setup();
  const own = {format: 1 as const, ordinary: {theme: 'dark'}, secrets: {}};
  await store.change(at(target), () => own);
  let active = true;
  await assert.rejects(install([TOKEN], async () => { active = false; throw new ShellStorageError('CONFLICT'); },
    () => { if (!active) throw new ShellStorageError('REVOKED'); }), {code: 'CONFLICT'});
  assert.deepEqual([await store.read(at(from)), await store.read(at(target))], [saved, own]);
  fault.write = true;
  await assert.rejects(install([TOKEN], async () => assert.fail('must not install without its settings')), {code: 'STORAGE_INDETERMINATE'});
  fault.write = false;
  assert.deepEqual([await store.read(at(from)), await store.read(at(target))], [saved, own]);
  await install([TOKEN]);
  assert.deepEqual(await store.read(at(from)), empty);
});

test('an update with an unknown outcome keeps the settings of both versions', async () => {
  const {store, install} = await setup();
  await assert.rejects(install([TOKEN], async () => { throw new ShellStorageError('STORAGE_INDETERMINATE'); }), {code: 'STORAGE_INDETERMINATE'});
  assert.deepEqual(await store.read(at(from)), saved);
  assert.deepEqual((await store.read(at(target))).ordinary, saved.ordinary);
});

test('a failed cleanup does not undo an installed update, and an identity change does not stop it', async () => {
  const {store, fault, install} = await setup();
  fault.remove = true;
  await install([]);
  fault.remove = false;
  assert.deepEqual([(await store.read(at(target))).ordinary, await store.read(at(from))], [saved.ordinary, saved]);
  let active = true;
  await install([], async () => { active = false; }, () => { if (!active) throw new ShellStorageError('REVOKED'); });
  assert.deepEqual(await store.read(at(from)), empty);
});

test('the review learns which secrets are saved, never their values, and an unreadable record does not block it', async () => {
  const {store, records, fault} = await setup();
  const owner = {user, publisher, appId, assertActive() {}};
  const offer = (previous = manifest(from), following = manifest(target)) => settingsOffer(store, owner, previous, following);
  assert.deepEqual(await offer(), {secrets: [TOKEN, PASSWORD]});
  assert.deepEqual(await offer(manifest(from, [], ['config'])), {secrets: [TOKEN, PASSWORD]});
  assert.equal(await offer(manifest(from, ['storage'])), undefined);
  assert.equal(await offer(manifest(from), manifest(from)), undefined);
  assert.equal(await offer(manifest('08'.repeat(32))), undefined);
  assert.equal(await settingsOffer(undefined, owner, manifest(from), manifest(target)), undefined);
  fault.read = true;
  assert.equal(await offer(), 'unreadable');
  fault.read = false;
  for (const key of records.keys()) records.set(key, 'damaged');
  assert.equal(await offer(), 'unreadable');
  await assert.rejects(settingsOffer(store, {...owner, assertActive() { throw new ShellStorageError('REVOKED'); }}, manifest(from), manifest(target)), {code: 'REVOKED'});
});
