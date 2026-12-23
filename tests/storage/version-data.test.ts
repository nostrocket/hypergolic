import test, {type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {snapshotWorkspace, emptyWorkspace, openNapplet, type NappletDescriptor} from '../../src/shell/workspace.ts';
import {openWorkspaceController} from '../../src/storage/workspace-controller.ts';
import type {SavedDataChoice} from '../../src/storage/version-data.ts';
import {assertCode, hex, registration, setup} from './harness.ts';

const [v1, v2, v3] = [hex(3), hex(4), hex(5)];

async function fixture(t: TestContext) {
  const {database, sqlite} = await setup(t);
  const app = database.bindApp(registration()).port;
  const store = (version: string, instanceId = 'instance_1') => database.bindStorage(registration({version, instanceId})).port;
  /** Everything a version holds, card data included. */
  const held = (version: string) => {
    const raw = sqlite.raw();
    const rows = raw.prepare('SELECT instance, key, value FROM saved_strings WHERE version = ? ORDER BY instance, key').all(version);
    raw.close(); sqlite.connections.delete(raw);
    return rows.map(row => [row['instance'], row['key'], row['value']].join('|'));
  };
  return {database, sqlite, app, store, held};
}

test('a newer version opened from a link is offered the data of the version used before', async t => {
  const {app, store, held} = await fixture(t);
  assert.equal(await app.openingOffer(v1, false), null);
  await app.selectOpened(v1, null);
  await store(v1).set('note', 'mine');
  await store(v1).set('draft', 'card only', 'instance');
  const offer = await app.openingOffer(v2, false);
  assert.deepEqual(offer, {from: v1, bytes: 8, ownBytes: 0});
  assert.deepEqual(held(v2), [], 'asking copies nothing');
  await app.selectOpened(v2, v1);
  assert.deepEqual(held(v2), ['|note|mine'], 'a new card starts without another card’s data');
  assert.deepEqual(held(v1), ['|note|mine', 'instance_1|draft|card only']);
  assert.equal(await app.selectedVersion(), v2);
  assert.equal(await app.openingOffer(v2, false), null);
  await store(v2).set('note', 'newer');
  assert.equal((await app.openingOffer(v3, false))?.from, v2);
});

test('starting empty keeps the other version’s data and is not asked again', async t => {
  const {app, store, held} = await fixture(t);
  await app.selectOpened(v1, null);
  await store(v1).set('note', 'mine');
  await app.selectOpened(v2, null);
  assert.deepEqual(held(v2), []);
  assert.deepEqual(held(v1), ['|note|mine']);
  assert.equal(await app.openingOffer(v2, false), null);
  assert.equal(await app.openingOffer(v1, false), null, 'returning to the data needs no question');
});

test('opening an older version that has its own data asks, and either answer keeps both copies', async t => {
  const {app, store, held} = await fixture(t);
  await app.selectOpened(v1, null);
  await store(v1).set('note', 'old');
  await app.selectOpened(v2, v1);
  assert.equal(await app.openingOffer(v1, false), null, 'identical copies need no question');
  await store(v2).set('note', 'latest');
  assert.deepEqual(await app.openingOffer(v1, false), {from: v2, bytes: 10, ownBytes: 7});
  assert.equal(await app.openingOffer(v1, true), null, 'a reopened card keeps the data it has');
  await app.selectOpened(v1, v2);
  assert.deepEqual([held(v1), held(v2)], [['|note|latest'], ['|note|old']]);
});

test('without a recorded version, only an empty version is offered data', async t => {
  const {app, store} = await fixture(t);
  await store(v1).set('note', 'short');
  await store(v2).set('note', 'a longer note');
  assert.equal(await app.openingOffer(v1, false), null);
  assert.equal((await app.openingOffer(v3, false))?.from, v2);
});

test('another identity, publisher or napplet is never offered this data', async t => {
  const {database, app, store} = await fixture(t);
  await app.selectOpened(v1, null);
  await store(v1).set('note', 'mine');
  for (const patch of [{user: hex(7)}, {publisher: hex(7)}, {appId: 'other'}]) {
    const other = registration({...patch, version: v2});
    assert.equal(await database.bindApp(other).port.openingOffer(v2, false), null);
    await database.bindApp(other).port.selectOpened(v2, v1);
    assert.equal(await database.bindStorage(other).port.get('note'), null);
  }
});

for (const prefix of ['UPDATE saved_strings', 'DELETE FROM saved_strings', 'INSERT INTO saved_strings', 'INSERT INTO selected_versions', 'COMMIT']) {
  test(`a failure at ${prefix} leaves both copies and the version in use unchanged`, async t => {
    const {app, sqlite, store, held} = await fixture(t);
    await store(v1).set('note', 'old');
    await app.selectOpened(v2, null);
    await store(v2).set('note', 'latest');
    sqlite.faults.push({prefix, mode: 'before'});
    await assert.rejects(app.selectOpened(v1, v2), assertCode('STORAGE_FAILURE'));
    assert.deepEqual([held(v1), held(v2)], [['|note|old'], ['|note|latest']]);
    assert.equal(await app.selectedVersion(), v2);
  });
}

const card = (id: string, version: string, event: number): NappletDescriptor =>
  ({id, title: 'Notes', publisher: hex(2), appId: 'test-app', source: 'published', version, eventId: hex(event)});

/** Version 1 updated to version 2, with shared and card data changed since. */
async function updated(t: TestContext) {
  const base = await fixture(t);
  const first = card('card_1', v1, 11), second = card('card_2', v2, 12), third = card('card_3', v1, 13);
  const controller = await openWorkspaceController(base.database.bindWorkspace(registration()), () => openNapplet(emptyWorkspace(), first), () => {});
  const install = (previous: NappletDescriptor, next: NappletDescriptor, savedData?: SavedDataChoice) =>
    controller.acceptUpdate({previous, next, savedData, assertActive() {}});
  await base.store(v1, 'card_1').set('note', 'old');
  await base.store(v1, 'card_1').set('draft', 'old draft', 'instance');
  await install(first, second);
  await base.store(v2, 'card_2').set('note', 'latest');
  await base.store(v2, 'card_2').set('draft', 'latest draft', 'instance');
  return {...base, controller, install, second, third};
}

test('a rollback stops until the person chooses, then installs with the latest data', async t => {
  const {app, controller, install, held, second, third} = await updated(t);
  assert.deepEqual(await app.updateOffer({from: v2, target: v1, previousCard: 'card_2'}), {from: v2, bytes: 27, ownBytes: 21});
  await assert.rejects(install(second, third), assertCode('TARGET_RETAINED'));
  assert.deepEqual(held(v1), ['|note|old', 'card_1|draft|old draft']);
  assert.deepEqual(controller.getSnapshot().workspace.sessions, [second]);

  await install(second, third, 'latest');
  assert.deepEqual(held(v1), ['|note|latest', 'card_1|draft|old draft', 'card_3|draft|latest draft']);
  assert.deepEqual(held(v2), ['|note|old', 'card_2|draft|latest draft']);
  assert.deepEqual(snapshotWorkspace(controller.getSnapshot().workspace).sessions, [third]);
  assert.equal(await app.selectedVersion(), v1);
});

test('a rollback can use the older data and keeps the latest copy', async t => {
  const {install, held, second, third} = await updated(t);
  await install(second, third, 'own');
  assert.deepEqual(held(v1), ['|note|old', 'card_3|draft|old draft']);
  assert.deepEqual(held(v2), ['|note|latest', 'card_2|draft|latest draft']);
});

test('the same two versions can replace each other repeatedly', async t => {
  const {app, install, store, second, third} = await updated(t);
  await install(second, third, 'latest');
  const fourth = card('card_4', v2, 14);
  await install(third, fourth, 'latest');
  assert.equal(await store(v2).get('note'), 'latest');
  assert.equal((await app.receipt('card_4'))?.fromVersion, v1);
  assert.equal(await app.receipt('card_2'), null);
});
