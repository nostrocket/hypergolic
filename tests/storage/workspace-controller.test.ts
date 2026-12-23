import test from 'node:test';
import assert from 'node:assert/strict';
import { openWorkspaceController } from '../../src/storage/workspace-controller.ts';
import { openShellDatabase } from '../../src/storage/database.ts';
import { emptyWorkspace, focusNapplet, openNapplet, showOverview, snapshotWorkspace } from '../../src/shell/workspace.ts';
import { assertCode, deferred, registration, setup } from './harness.ts';
import type { NappletDescriptor } from '../../src/shell/workspace.ts';
const descriptor = (id: string): NappletDescriptor => ({id, title:id, publisher:'02'.repeat(32), appId:'test-app', version:'03'.repeat(32), source:'published', eventId:'04'.repeat(32)});
const seed = () => openNapplet(openNapplet(emptyWorkspace(), descriptor('one')), descriptor('two'));
const accept = () => undefined;

test('controller persists its seed once and restores explicit empty without reseeding', async t => {
  const { sqlite, database } = await setup(t);
  const owner = registration();
  const first = await openWorkspaceController(database.bindWorkspace(owner), seed, accept);
  assert.equal(first.getSnapshot().workspace.focusedId, 'two');
  assert.equal(first.getSnapshot().saving, false);
  first.change(emptyWorkspace()); await first.flush(); await database.close();
  const nextDatabase = await openShellDatabase(sqlite, 'android');
  const second = await openWorkspaceController(nextDatabase.bindWorkspace(owner), () => { throw Error('must not reseed'); }, accept);
  assert.deepEqual(second.getSnapshot().workspace, emptyWorkspace());
});

test('controller keeps stable immutable snapshots and live overview while serializing only durable descriptors', async t => {
  const { database } = await setup(t);
  const binding = database.bindWorkspace(registration());
  const controller = await openWorkspaceController(binding, seed, accept);
  assert.equal(controller.getSnapshot(), controller.getSnapshot());
  let notices = 0; const unsubscribe = controller.subscribe(() => { notices++; });
  const first = controller.getSnapshot().workspace.sessions[0];
  const next = showOverview(controller.getSnapshot().workspace);
  controller.change(next); await controller.flush();
  assert.equal(controller.getSnapshot().workspace.overview, true);
  assert.equal(controller.getSnapshot().workspace.sessions[0], first);
  controller.change({...next, sessions: next.sessions.map(row => ({...row}))});
  assert.notEqual(controller.getSnapshot().workspace.sessions[0], first);
  await controller.flush();
  assert(Object.isFrozen(controller.getSnapshot().workspace.sessions));
  assert.equal((await binding.port.load())!.snapshot.lastActiveId, 'two');
  assert(notices > 0); unsubscribe(); const count = notices;
  controller.change(focusNapplet(next, 'one')); await controller.flush(); assert.equal(notices, count);
});

test('rapid changes retain only the newest pending save without stale revision overwrite', async t => {
  const { database, sqlite } = await setup(t);
  const binding = database.bindWorkspace(registration());
  const controller = await openWorkspaceController(binding, seed, accept);
  const entered = deferred(), release = deferred(); let held = false;
  sqlite.onStep = async sql => { if (sql === 'BEGIN IMMEDIATE' && !held) { held = true; entered.resolve(); await release.promise; } };
  controller.change(focusNapplet(seed(), 'one')); await entered.promise;
  for (let index = 0; index < 200; index++) controller.change(focusNapplet(seed(), index % 2 ? 'two' : 'one'));
  controller.change(emptyWorkspace());
  assert.equal(controller.getSnapshot().saving, true);
  assert.deepEqual(controller.getSnapshot().workspace, emptyWorkspace());
  release.resolve(); await controller.flush();
  assert.equal(controller.getSnapshot().saving, false); assert.equal(controller.getSnapshot().error, null);
  const saved = (await binding.port.load())!;
  assert.equal(saved.revision, 2); assert.deepEqual(saved.snapshot, snapshotWorkspace(emptyWorkspace()));
});

type Disk = Awaited<ReturnType<typeof setup>>['sqlite'];
const stored = async (database: Awaited<ReturnType<typeof setup>>['database']) => (await database.bindWorkspace(registration()).port.load())!;
/** Every save fails until `works()` is called. */
function brokenSaves(sqlite: Disk, message = 'TEST ONLY raw diagnostic') {
  let attempts = 0;
  sqlite.onStep = sql => { if (sql.startsWith('UPDATE workspaces')) { attempts++; throw Error(message); } };
  return {attempts: () => attempts, works: () => { sqlite.onStep = undefined; }};
}

test('a failed save keeps the workspace usable and unsaved until Retry saves the newest state', async t => {
  const { database, sqlite } = await setup(t);
  const controller = await openWorkspaceController(database.bindWorkspace(registration()), seed, accept);
  const disk = brokenSaves(sqlite);
  controller.change(focusNapplet(seed(), 'one')); await controller.flush();
  assert.deepEqual([controller.getSnapshot().unsaved, controller.getSnapshot().error, controller.getSnapshot().saving], ['failed', null, false]);
  assert.equal(controller.getSnapshot().workspace.focusedId, 'one');
  assert.equal(controller.admitView('one'), true);
  controller.change(emptyWorkspace()); await controller.flush();
  assert.deepEqual(controller.getSnapshot().workspace, emptyWorkspace());
  assert.equal(controller.getSnapshot().unsaved, 'failed');
  controller.retry();
  assert.deepEqual([controller.getSnapshot().unsaved, controller.getSnapshot().saving], ['failed', true]);
  await controller.flush();
  assert.equal(controller.getSnapshot().unsaved, 'failed');
  assert.equal(disk.attempts(), 3, 'One attempt for each change and each Retry, and none in between');
  assert.equal((await stored(database)).snapshot.lastActiveId, 'two');
  disk.works(); controller.retry(); await controller.flush();
  assert.deepEqual([controller.getSnapshot().unsaved, controller.getSnapshot().saving], [null, false]);
  assert.deepEqual((await stored(database)).snapshot, snapshotWorkspace(emptyWorkspace()));
});

test('the next change saves everything after a failed save, without Retry', async t => {
  const { database, sqlite } = await setup(t);
  const controller = await openWorkspaceController(database.bindWorkspace(registration()), seed, accept);
  sqlite.faults.push({ prefix: 'UPDATE workspaces', mode: 'before' });
  controller.change(focusNapplet(seed(), 'one')); await controller.flush();
  assert.equal(controller.getSnapshot().unsaved, 'failed');
  controller.change(emptyWorkspace()); await controller.flush();
  assert.equal(controller.getSnapshot().unsaved, null);
  assert.deepEqual((await stored(database)).snapshot, snapshotWorkspace(emptyWorkspace()));
});

test('a change made during a failing save gets its own attempt', async t => {
  const { database, sqlite } = await setup(t);
  const controller = await openWorkspaceController(database.bindWorkspace(registration()), seed, accept);
  const entered = deferred(), release = deferred(); let failures = 0;
  sqlite.onStep = async sql => {
    if (!sql.startsWith('UPDATE workspaces') || failures++) return;
    entered.resolve(); await release.promise; throw Error('TEST ONLY raw diagnostic');
  };
  controller.change(focusNapplet(seed(), 'one')); await entered.promise;
  controller.change(emptyWorkspace()); release.resolve(); await controller.flush();
  assert.equal(controller.getSnapshot().unsaved, null);
  assert.deepEqual((await stored(database)).snapshot, snapshotWorkspace(emptyWorkspace()));
});

test('a full disk is named, and saving works again once there is room', async t => {
  const { database, sqlite } = await setup(t);
  const controller = await openWorkspaceController(database.bindWorkspace(registration()), seed, accept);
  // SQLite itself refuses to grow the file, with the same error as a full device.
  const connection = [...sqlite.connections][0]!;
  const limit = (pages: number) => connection.exec(`PRAGMA max_page_count = ${pages}`);
  limit(1);
  const many = Array.from({length: 40}, (_, index) => descriptor('card-' + index)).reduce(openNapplet, emptyWorkspace());
  controller.change(many); await controller.flush();
  assert.equal(controller.getSnapshot().unsaved, 'disk-full');
  limit(100_000); controller.retry(); await controller.flush();
  assert.equal(controller.getSnapshot().unsaved, null);
  assert.equal((await stored(database)).snapshot.sessions.length, 40);
});

test('a lost commit acknowledgement is settled by reading the database, not by writing again', async t => {
  const { database, sqlite } = await setup(t);
  const controller = await openWorkspaceController(database.bindWorkspace(registration()), seed, accept);
  const writes = () => sqlite.calls.filter(call => call.sql.startsWith('UPDATE workspaces')).length;
  const before = writes();
  sqlite.faults.push({ prefix: 'COMMIT', mode: 'after' });
  controller.change(emptyWorkspace()); await controller.flush();
  assert.deepEqual([controller.getSnapshot().unsaved, controller.getSnapshot().error], [null, null]);
  assert.equal(writes(), before + 1);
  controller.change(seed()); await controller.flush();
  assert.equal(controller.getSnapshot().unsaved, null);
  assert.equal((await stored(database)).snapshot.lastActiveId, 'two');
});

test('an uncertain save stays unsaved while the database cannot be read, then settles on Retry', async t => {
  const { database, sqlite } = await setup(t);
  const controller = await openWorkspaceController(database.bindWorkspace(registration()), seed, accept);
  sqlite.faults.push({ prefix: 'COMMIT', mode: 'after' }, { prefix: 'SELECT revision, payload FROM workspaces', mode: 'before', nth: 2 });
  controller.change(emptyWorkspace()); await controller.flush();
  assert.equal(controller.getSnapshot().unsaved, 'failed');
  controller.retry(); await controller.flush();
  assert.equal(controller.getSnapshot().unsaved, null);
  assert.deepEqual((await stored(database)).snapshot, snapshotWorkspace(emptyWorkspace()));
});

test('a workspace changed by another writer is never overwritten, and the live one stays usable', async t => {
  const { database, sqlite } = await setup(t);
  const controller = await openWorkspaceController(database.bindWorkspace(registration()), seed, accept);
  const other = database.bindWorkspace(registration()).port;
  await other.save(snapshotWorkspace(emptyWorkspace()), (await other.load())!.revision);
  controller.change(focusNapplet(seed(), 'one')); await controller.flush();
  assert.deepEqual([controller.getSnapshot().unsaved, controller.getSnapshot().error], ['restart', null]);
  const calls = sqlite.calls.length;
  controller.retry(); controller.change(focusNapplet(seed(), 'two')); await controller.flush();
  assert.equal(sqlite.calls.length, calls, 'Nothing more is written');
  assert.deepEqual([controller.getSnapshot().workspace.focusedId, controller.getSnapshot().saving], ['two', false]);
  assert.deepEqual((await other.load())!.snapshot, snapshotWorkspace(emptyWorkspace()));
});

test('a connection that had to be closed asks for a restart and keeps the workspace', async t => {
  const { database, sqlite } = await setup(t);
  const controller = await openWorkspaceController(database.bindWorkspace(registration()), seed, accept);
  sqlite.faults.push({ prefix: 'UPDATE workspaces', mode: 'before' }, { prefix: 'IS_TRANSACTION', mode: 'before' });
  controller.change(focusNapplet(seed(), 'one')); await controller.flush();
  assert.deepEqual([controller.getSnapshot().unsaved, controller.getSnapshot().error], ['restart', null]);
  assert.equal(controller.getSnapshot().workspace.focusedId, 'one');
});

test('an update is refused while the workspace cannot be saved', async t => {
  const { database, sqlite } = await setup(t);
  const controller = await openWorkspaceController(database.bindWorkspace(registration()), seed, accept);
  brokenSaves(sqlite);
  controller.change(focusNapplet(seed(), 'one')); await controller.flush();
  const previous = controller.getSnapshot().workspace.sessions[0]!;
  const next = {...descriptor('next'), version: '05'.repeat(32), eventId: '06'.repeat(32)};
  await assert.rejects(controller.acceptUpdate({previous, next, assertActive() {}}), assertCode('STORAGE_FAILURE'));
  assert.equal(controller.getSnapshot().workspace.sessions[0], previous);
});

test('revocation while a write awaits prevents completion and all queued writes', async t => {
  const { database, sqlite } = await setup(t);
  const controller = await openWorkspaceController(database.bindWorkspace(registration()), seed, accept);
  const entered = deferred(), release = deferred(); let held = false;
  sqlite.onStep = async sql => { if (sql === 'BEGIN IMMEDIATE' && !held) { held = true; entered.resolve(); await release.promise; } };
  controller.change(focusNapplet(seed(), 'one')); await entered.promise;
  controller.change(emptyWorkspace()); controller.revoke(); release.resolve(); await controller.flush();
  assert.equal(controller.getSnapshot().error, 'REVOKED');
  assert.equal((await database.bindWorkspace(registration()).port.load())!.snapshot.lastActiveId, 'two');
});

test('unavailable restored napplets fail before replacement or a write', async t => {
  const { database, sqlite } = await setup(t);
  const binding = database.bindWorkspace(registration()); await binding.port.save(snapshotWorkspace(seed()), null);
  const before = sqlite.calls.filter(call => call.sql.startsWith('UPDATE workspaces')).length;
  await assert.rejects(openWorkspaceController(binding, () => { throw Error('must not seed'); }, () => { throw Error('unverified'); }), assertCode('STORAGE_FAILURE'));
  assert.equal(sqlite.calls.filter(call => call.sql.startsWith('UPDATE workspaces')).length, before);
});

test('Home shortcuts remain isolated across identities and process-style reopen', async t => {
  const {pinNapplet, unpinNapplet, pinnedNapplets, showHome} = await import('../../src/shell/pins.ts');
  const {sqlite, database} = await setup(t);
  const firstOwner = registration();
  const otherOwner = registration({user: '99'.repeat(32)});
  const first = await openWorkspaceController(database.bindWorkspace(firstOwner), emptyWorkspace, accept);
  first.change(showHome(pinNapplet(first.getSnapshot().workspace, descriptor('saved'))));
  await first.flush();
  const second = await openWorkspaceController(database.bindWorkspace(otherOwner), emptyWorkspace, accept);
  second.change(unpinNapplet(second.getSnapshot().workspace, pinnedNapplets(second.getSnapshot().workspace)[0]));
  await second.flush(); await database.close();
  const reopened = await openShellDatabase(sqlite, 'android');
  const restored = await openWorkspaceController(reopened.bindWorkspace(firstOwner), emptyWorkspace, accept);
  const other = await openWorkspaceController(reopened.bindWorkspace(otherOwner), emptyWorkspace, accept);
  assert.deepEqual(pinnedNapplets(restored.getSnapshot().workspace).map(pin => pin.title), ['Discover', 'saved']);
  assert.deepEqual(pinnedNapplets(other.getSnapshot().workspace), []);
});

test('return paths survive a workspace save in memory but never cross an identity or reopening', async t => {
  const { database } = await setup(t);
  const owner = registration();
  const controller = await openWorkspaceController(database.bindWorkspace(owner), seed, accept);
  const initial = controller.getSnapshot().workspace;
  controller.change({...focusNapplet(initial,'one'),intentTrail:['two','one']});
  await controller.flush();
  assert.deepEqual(controller.getSnapshot().workspace.intentTrail,['two','one']);
  const other = await openWorkspaceController(database.bindWorkspace(registration({user:'fa'.repeat(32)})),seed,accept);
  assert.equal(other.getSnapshot().workspace.intentTrail,undefined);
  const restored=await openWorkspaceController(database.bindWorkspace(owner),seed,accept);
  assert.equal(restored.getSnapshot().workspace.intentTrail,undefined);
  assert.equal(restored.getSnapshot().workspace.focusedId,'one');
});
