import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createIdentityDataEraser, createSavedDataService} from '../../src/napplets/saved-data.ts';
import {openPublishedArtifactCache, publishedArtifactRows, PUBLISHED_ARTIFACT_CACHE_DATABASE} from '../../src/napplets/published-artifact-cache.ts';
import {createUpdateHistory, updateHistoryRows} from '../../src/napplets/update-history.ts';
import {IDENTITY_DATA_DATABASE, openIdentityCache} from '../../src/identity/identity-cache.ts';
import {openIdentityListAccess} from '../../src/identity/identity-permissions.ts';
import {openOutboxRelayListCache, OUTBOX_CACHE_DATABASE} from '../../src/outbox/relay-list-cache.ts';
import {openDeliveryStore} from '../../src/outbox/delivery-store.ts';
import {openConfigStore} from '../../src/presentation/config-store.ts';
import {openNotifyPermissions} from '../../src/presentation/notify-permissions.ts';
import {openRoutingCatalog} from '../../src/routing/routing-catalog.ts';
import {createIdentityErasure} from '../../src/security/identity-erasure.ts';
import type {VaultSnapshot} from '../../src/security/identity-vault-model.ts';
import {builtInSettings, bundledDescriptor, resolveBundledSession} from '../../src/shell/fixtures.ts';
import {closeNapplet, emptyWorkspace, openNapplet, snapshotWorkspace, type NappletDescriptor, type Workspace} from '../../src/shell/workspace.ts';
import type {ShellDatabase} from '../../src/storage/database.ts';
import {SHELL_DATABASE} from '../../src/storage/schema.ts';
import {ShellStorageError} from '../../src/storage/ports.ts';
import {hex, registration, setup, type DiskSQLite} from './harness.ts';

const MINE = hex(1), OTHER = hex(9);
const record = {format: 1 as const, ordinary: {theme: 'dark'}, secrets: {'["token"]': 'public-test-token'}};
const at = (version: number, patch = {}) => registration({version: hex(version), ...patch});
const app = {publisher: hex(2), appId: 'test-app'};

async function openSettings() {
  const records = new Map<string, string>(), fault = {remove: false};
  const settings = await openConfigStore({
    isAvailableAsync: async () => true,
    getItemAsync: async key => records.get(key) ?? null,
    setItemAsync: async (key, value) => { records.set(key, value); },
    deleteItemAsync: async key => { if (fault.remove) throw new Error('Native failure'); records.delete(key); },
  }, async text => createHash('sha256').update(text).digest('hex'), 6);
  return {settings, records, fault};
}
async function save(database: ShellDatabase, scope: ReturnType<typeof at>, value: string) {
  const {port, revoke} = database.bindStorage(scope);
  await port.set('note', value);
  revoke();
}
const versionsOf = async (database: ShellDatabase, user = MINE) =>
  (await database.bindSavedData({user, assertActive() {}}).port.versions()).map(item => item.version).sort();

function service(database: ShellDatabase, settings: Awaited<ReturnType<typeof openSettings>>['settings'], workspace: Partial<Workspace> = {}) {
  const state = {user: MINE, epoch: 1, revision: 1, available: true, ownerAvailable: true, foreground: true};
  const current = {sessions: [], pins: [], ...workspace};
  const identity = {sessionAuthority: () => ({user: MINE, epoch: 1, assertActive() {}}),
    getSnapshot: () => ({session: {workspace: {getSnapshot: () => ({workspace: current})}}})} as unknown as Parameters<typeof createSavedDataService>[0]['identity'];
  return {state, current, data: createSavedDataService({database, settings, identity, native: {state: () => state}})};
}

test('an update keeps the installed version and one previous copy, for that napplet and identity only', async t => {
  const {database} = await setup(t);
  const control = database.bindApp(at(3)).port;
  await control.selectInitialVersion(hex(3));
  await save(database, at(3), 'first');
  for (const other of [{user: OTHER}, {appId: 'other-app'}, {publisher: hex(8)}]) await save(database, at(3, other), 'not mine');
  const read = (version: number, patch = {}) => database.bindStorage(at(version, patch)).port.get('note');
  const update = (from: number, target: number) => control.acceptUpdate({fromVersion: hex(from), targetVersion: hex(target),
    targetEventId: hex(target + 20), receiptId: 'update-' + target, assertFrozen() {}});
  await update(3, 4);
  assert.deepEqual([await read(3), await read(4)], ['first', 'first']);
  await save(database, at(4), 'second');
  await update(4, 5);
  assert.deepEqual([await read(3), await read(4), await read(5)], [null, 'second', 'second']);
  assert.equal(await control.receipt('update-4'), null);
  assert.equal((await control.receipt('update-5'))?.fromVersion, hex(4));
  for (const other of [{user: OTHER}, {appId: 'other-app'}, {publisher: hex(8)}]) assert.equal(await read(3, other), 'not mine');
});

test('a failed update deletes nothing', async t => {
  const {database, sqlite} = await setup(t);
  const control = database.bindApp(at(4)).port;
  await save(database, at(3), 'older');
  await control.selectInitialVersion(hex(4));
  await save(database, at(4), 'current');
  sqlite.faults.push({prefix: 'DELETE FROM update_receipts', mode: 'before', nth: 2});
  await assert.rejects(control.acceptUpdate({fromVersion: hex(4), targetVersion: hex(5), targetEventId: hex(25), receiptId: 'failed', assertFrozen() {}}));
  assert.equal(await database.bindStorage(at(3)).port.get('note'), 'older');
  assert.equal(await control.selectedVersion(), hex(4));
});

test('Settings lists what each napplet saved and removes one napplet for this identity only', async t => {
  const {database} = await setup(t), {settings, records} = await openSettings();
  await save(database, at(3), 'four'.repeat(3));
  await save(database, at(4), 'more');
  await database.importDocument!(at(4), 'photo.jpg', new Uint8Array(100));
  await settings.change(at(3), () => record);
  const configOnly = at(5, {appId: 'settings-only'});
  await database.bindApp(configOnly).port.recordVersion(configOnly.version);
  await settings.change(configOnly, () => record);
  await database.bindApp(at(5, {appId: 'nothing-saved'})).port.recordVersion(hex(5));
  await save(database, at(3, {user: OTHER}), 'theirs');
  await settings.change(at(3, {user: OTHER}), () => record);
  const pin = {...app, title: 'Field notes'} as NappletDescriptor;
  const {data, state} = service(database, settings, {pins: [pin]});
  const list = await data.list();
  assert.deepEqual(list, [
    {...app, title: 'Field notes', bytes: 4 + 12 + 4 + 4 + 100, openCards: 0, builtIn: false},
    {publisher: hex(2), appId: 'settings-only', title: 'settings-only', bytes: 0, openCards: 0, builtIn: false},
  ]);
  assert.doesNotMatch(JSON.stringify(list), /public-test-token|four/);

  const grant = database.bindApp(at(3)).port;
  await grant.replaceAccessGrant(['storage'], null);
  assert.deepEqual((await data.remove(app)).map(row => row.appId), ['settings-only']);
  assert.equal(await database.bindStorage(at(3)).port.get('note'), null);
  assert.deepEqual((await grant.readAccessGrant())?.domains, ['storage']);
  assert.deepEqual((await settings.read(at(3))).ordinary, {});
  assert.equal(await database.bindStorage(at(3, {user: OTHER})).port.get('note'), 'theirs');
  assert.deepEqual(await settings.read(at(3, {user: OTHER})), record);
  assert.equal(records.size, 2);
  state.foreground = false;
  await assert.rejects(data.remove({publisher: hex(2), appId: 'settings-only'}), {code: 'REVOKED'});
});

test('data stays while a card is open, and a failed removal can be repeated', async t => {
  const {database} = await setup(t), {settings, fault} = await openSettings();
  await save(database, at(3), 'mine');
  await settings.change(at(3), () => record);
  const card = {...app, title: 'Field notes'} as NappletDescriptor;
  const {data, current} = service(database, settings, {sessions: [card]});
  assert.equal((await data.list())[0]?.openCards, 1);
  await assert.rejects(data.remove(app), {code: 'BUSY'});
  current.sessions = [];
  fault.remove = true;
  await assert.rejects(data.remove(app), {code: 'STORAGE_INDETERMINATE'});
  assert.equal(await database.bindStorage(at(3)).port.get('note'), 'mine');
  fault.remove = false;
  assert.deepEqual(await data.remove(app), []);
  assert.deepEqual(await settings.read(at(3)), {format: 1, ordinary: {}, secrets: {}});
});

test('an open card of a built-in napplet also keeps its data', async t => {
  const {database} = await setup(t), {settings} = await openSettings();
  for (const variant of ['state-lab', 'state-lab-other-publisher'] as const) {
    const card = bundledDescriptor(variant, 1), {publisher, appId, version} = resolveBundledSession(card);
    await save(database, at(3, {publisher, appId, version}), 'mine');
    const {data, current} = service(database, settings, {sessions: [card]});
    const row = (await data.list()).find(item => item.publisher === publisher);
    assert.deepEqual([row?.title, row?.openCards, row?.builtIn], ['State Lab', 1, true]);
    await assert.rejects(data.remove({publisher, appId}), {code: 'BUSY'});
    current.sessions = [];
    assert.ok(!(await data.remove({publisher, appId})).some(item => item.publisher === publisher));
  }
});

/** Counts one identity's rows in every table of every database that has a column for it. */
function rowsFor(sqlite: DiskSQLite, user: string) {
  const counts: Record<string, number> = {};
  for (const name of [SHELL_DATABASE, 'hypergolic-identity-list-access-v1.db', 'hypergolic-notify-v1.db', 'hypergolic-routing-v2.db', 'hypergolic-outbox-delivery-v1.db',
    PUBLISHED_ARTIFACT_CACHE_DATABASE, 'hypergolic-pin-updates-v1.db', IDENTITY_DATA_DATABASE, OUTBOX_CACHE_DATABASE]) {
    const db = sqlite.raw(name);
    for (const {table, owner} of db.prepare("SELECT m.name AS 'table', c.name AS owner FROM sqlite_schema m JOIN pragma_table_info(m.name) c WHERE m.type = 'table' AND c.name IN ('user', 'owner')").all() as {table: string; owner: string}[])
      counts[table] = Number(db.prepare(`SELECT count(*) AS count FROM ${table} WHERE ${owner} = ?`).get(user)!.count);
  }
  return counts;
}

test('a recently closed napplet keeps its name, and deleting the identity finds its settings', async t => {
  const {database} = await setup(t), {settings, records} = await openSettings();
  const card = {id: '00000000-0000-4000-8000-000000000001', title: 'Field notes', ...app, version: hex(7), source: 'published', eventId: hex(8)} as const;
  const closed = closeNapplet(openNapplet(emptyWorkspace(), card), card.id);
  await save(database, at(3), 'mine');
  assert.equal((await service(database, settings, closed).data.list())[0]!.title, 'Field notes');
  // An older app version did not record these settings, so only the workspace leads to them.
  await settings.change(at(7), () => record);
  await database.bindWorkspace({user: MINE, assertActive() {}}).port.save(snapshotWorkspace(closed), null);
  await createIdentityDataEraser({database, settings, others: [], caches: []})(MINE);
  assert.equal(records.size, 0);
  assert.equal(await database.bindWorkspace({user: MINE, assertActive() {}}).port.load(), null);
});

test('deleting an identity erases all of its napplet data and nothing of anyone else, after any interruption', async t => {
  const {database, sqlite} = await setup(t), {settings, records, fault} = await openSettings();
  let policy: readonly {user: string}[] = [];
  const access = await openIdentityListAccess(sqlite, 'ios', {replace(owners) { policy = owners; }}, () => OTHER);
  const notify = await openNotifyPermissions(sqlite, 'ios'), routing = await openRoutingCatalog(sqlite, 'ios');
  const delivery = await openDeliveryStore(sqlite, 'ios');
  const profiles = await openIdentityCache(sqlite, 'ios'), relayLists = await openOutboxRelayListCache(sqlite, 'ios'), history = createUpdateHistory(sqlite);
  const cacheOwner = {owner: at(3), epoch: 1, currentEpoch: () => 1}, caches = [publishedArtifactRows(sqlite), updateHistoryRows(sqlite), profiles, relayLists];
  // Neither database exists until it is first used.
  for (const cache of caches) await cache.eraseUser(MINE);
  await (await openPublishedArtifactCache(sqlite, cacheOwner)).close();
  const artifacts = sqlite.raw(PUBLISHED_ARTIFACT_CACHE_DATABASE), signal = new AbortController().signal;
  const card = {id: '00000000-0000-4000-8000-000000000001', title: 'Old card', ...app, version: hex(7), source: 'published', eventId: hex(8)} as const;
  const identity = sqlite.raw('hypergolic-identity-list-access-v1.db'), routes = sqlite.raw('hypergolic-routing-v2.db'), queued = sqlite.raw('hypergolic-outbox-delivery-v1.db');
  for (const user of [MINE, OTHER]) {
    const scope = at(3, {user}), control = database.bindApp(scope).port;
    await control.selectInitialVersion(hex(3));
    await save(database, scope, 'private');
    await control.acceptUpdate({fromVersion: hex(3), targetVersion: hex(4), targetEventId: hex(24), receiptId: 'update', assertFrozen() {}});
    await database.importDocument!(scope, 'photo.jpg', new Uint8Array(10));
    await database.document!({...scope, fsProfile: 'documents-tree-v1'}, {id: '1', type: 'fs.mkdir', path: '/Documents/trips'});
    await control.replaceAccessGrant(['storage'], null);
    // This card was last opened by an app version that did not record its settings.
    await database.bindWorkspace({user, assertActive() {}}).port.save(snapshotWorkspace(openNapplet(emptyWorkspace(), card)), null);
    for (const version of [3, 4, 7]) await settings.change(at(version, {user}), () => record);
    await settings.change(at(3, {user, ...builtInSettings[0]}), () => record);
    await notify.grant(scope, '');
    identity.prepare('INSERT INTO identity_list_access VALUES (?, ?, ?)').run(user, hex(2), 'test-app');
    identity.prepare("INSERT INTO identity_sensitive_access VALUES (?, ?, ?, 'zaps')").run(user, hex(2), 'test-app');
    identity.prepare('INSERT INTO identity_message_access VALUES (?, ?, ?, ?)').run(user, hex(2), 'test-app', hex(3));
    routes.prepare("INSERT INTO routing_catalog VALUES (?, ?, 'test-app', ?, '{}')").run(user, hex(2), hex(8));
    routes.prepare("INSERT INTO routing_defaults VALUES (?, 'note', ?, 'test-app')").run(user, hex(2));
    queued.prepare("INSERT INTO deliveries VALUES (?, ?, 'test-app', 'one', '{}')").run(user, hex(2));
    artifacts.prepare("INSERT INTO verified_published_artifacts (user, publisher, identifier, event_id, signed_event, html, byte_count) VALUES (?, ?, 'test-app', ?, '{}', x'00', 3)").run(user, hex(2), hex(8));
    await history.write({user, assertActive() {}}, {manualOnly: true, records: []});
    await profiles.write(user, 'profile', {fetchedAt: 1, events: []}, () => {}, signal);
    await relayLists.write(user, hex(2), {fetchedAt: 1, event: null}, () => {}, signal);
  }
  const before = rowsFor(sqlite, OTHER);
  assert.ok(Object.values(rowsFor(sqlite, MINE)).every(count => count > 0), JSON.stringify(rowsFor(sqlite, MINE)));
  assert.equal(records.size, 8);

  const erase = createIdentityDataEraser({database, settings, others: [access, notify, routing, delivery], caches});
  // A permission store that could not open must not let the deletion finish.
  await assert.rejects(createIdentityDataEraser({database, settings, others: [null], caches})(MINE), ShellStorageError);
  fault.remove = true;
  await assert.rejects(erase(MINE));
  fault.remove = false;
  sqlite.faults.push({prefix: 'DELETE FROM workspaces', mode: 'before'});
  await assert.rejects(erase(MINE));
  assert.ok((await versionsOf(database)).length > 0);
  // A cache that fails keeps the deletion pending, but none of the data itself.
  sqlite.faults.push({prefix: 'DELETE FROM verified_published_artifacts', mode: 'before'});
  await assert.rejects(erase(MINE));
  assert.deepEqual(Object.keys(rowsFor(sqlite, MINE)).filter(table => rowsFor(sqlite, MINE)[table]).sort(), ['identity_cache', 'pin_updates', 'relay_lists', 'verified_published_artifacts']);
  await erase(MINE);
  await erase(MINE);
  assert.ok(Object.values(rowsFor(sqlite, MINE)).every(count => count === 0), JSON.stringify(rowsFor(sqlite, MINE)));
  assert.deepEqual(rowsFor(sqlite, OTHER), before);
  assert.equal(records.size, 4);
  assert.deepEqual(await settings.read(at(7, {user: OTHER})), record);
  assert.ok(policy.length === 0 || policy.every(item => item.user === OTHER));
  await assert.rejects(access.eraseUser(OTHER));
});

test('an interrupted erasure resumes after the napplet stores open, and never stops the vault from opening', async () => {
  const marks = new Set<string>(), calls: string[] = [];
  const catalog = {
    async markIdentityErasure(_vault: string, account: string) { marks.add(account); },
    async reconcileIdentityErasures(_vault: string, accounts: readonly string[], _pending: string | null,
      eraseKey: (user: string) => Promise<void>, eraseData: (user: string) => Promise<void>) {
      for (const user of marks) {
        if (!accounts.includes(user)) { await eraseKey(user); await eraseData(user); }
        marks.delete(user);
      }
    },
  };
  const snapshot = (...users: string[]) => ({vaultId: 'vault', identities: users.map(pubkey => ({pubkey})), pendingDeletion: null}) as unknown as VaultSnapshot;
  let keyFails = false, dataFails = true;
  const erasure = createIdentityErasure(async () => catalog, async () => { if (keyFails) throw new Error('Key store'); });
  const eraseData = async (user: string) => { if (dataFails) throw new Error('Data store'); calls.push(user); };
  await erasure.prepare('vault', MINE);
  await erasure.reconcile(snapshot(OTHER));
  await erasure.start(snapshot(OTHER), eraseData);
  assert.deepEqual([[...marks], calls], [[MINE], []]);
  dataFails = false;
  await erasure.reconcile(snapshot(OTHER));
  assert.deepEqual([[...marks], calls], [[], [MINE]]);
  // Only a recorded deletion erases. An identity that is merely missing keeps its data.
  await erasure.reconcile(snapshot());
  assert.deepEqual(calls, [MINE]);
  keyFails = true;
  await erasure.prepare('vault', MINE);
  await assert.rejects(erasure.reconcile(snapshot(OTHER)), /Key store/);
});
