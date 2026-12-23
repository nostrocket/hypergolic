import assert from 'node:assert/strict';
import {test, type TestContext} from 'node:test';
import {publishedOpenFailureText, publishedSettingsActions} from '../../src/shell/published-settings-actions.ts';
import {pinNapplet} from '../../src/shell/pins.ts';
import {emptyWorkspace, openNapplet, type NappletDescriptor} from '../../src/shell/workspace.ts';
import {openWorkspaceController} from '../../src/storage/workspace-controller.ts';
import {deferred, registration, setup} from './harness.ts';

const previous: NappletDescriptor = {id: 'first', title: 'First', publisher: 'a'.repeat(64), appId: 'game',
  source: 'published', eventId: 'b'.repeat(64), version: 'c'.repeat(64)};
const next: NappletDescriptor = {...previous, id: 'next', eventId: 'd'.repeat(64), version: 'e'.repeat(64)};
const approve = async () => true;

async function fixture(t: TestContext, updating = false) {
  const {database} = await setup(t);
  const controller = await openWorkspaceController(database.bindWorkspace(registration()),
    () => updating ? pinNapplet(openNapplet(emptyWorkspace(), previous), previous) : emptyWorkspace(), () => {});
  const staged = deferred();
  const discarded: string[] = [];
  const navigation: string[] = [];
  const prepare = async () => { await staged.promise; return next; };
  const actions = publishedSettingsActions({
    runtime: {openPublishedLink: prepare, preparePublishedUpdate: prepare,
      commitPublishedUpdate: (previous, next, assertActive) => controller.acceptUpdate({previous, next, assertActive}),
      discardPublished: id => { discarded.push(id); }},
    blocked: false, getWorkspace: () => controller.getSnapshot().workspace,
    change: controller.change, position: {set: () => navigation.push('position')},
    progress: {set: () => navigation.push('progress')},
    setSettings: () => navigation.push('settings'),
  });
  return {actions, controller, discarded, navigation, staged, database};
}

test('Settings releases a stage when the workspace freezes during preparation', async t => {
  const {actions, controller, discarded, navigation, staged} = await fixture(t);
  const opening = actions.openPublished('link', new AbortController().signal, approve);
  controller.freeze();
  staged.resolve();
  await assert.rejects(opening, error => /could not be added/.test(publishedOpenFailureText(error)));
  assert.deepEqual(controller.getSnapshot().workspace.sessions, []);
  assert.deepEqual(discarded, [next.id]);
  assert.deepEqual(navigation, []);
});

test('Settings releases a stage if cancelled before workspace handoff', async t => {
  const {actions, controller, discarded, navigation, staged} = await fixture(t);
  const cancel = new AbortController();
  const opening = actions.openPublished('link', cancel.signal, approve);
  cancel.abort();
  staged.resolve();
  await assert.rejects(opening, /cancelled/);
  assert.deepEqual(controller.getSnapshot().workspace.sessions, []);
  assert.deepEqual(discarded, [next.id]);
  assert.deepEqual(navigation, []);
});

test('a refused update releases only the new stage and keeps the previous pin', async t => {
  const {actions, controller, discarded, navigation, staged} = await fixture(t, true);
  const steps: string[] = [];
  const updating = actions.checkPublishedUpdate(previous, new AbortController().signal, approve, approve,
    false, 'home', next.eventId, step => steps.push(step));
  controller.freeze();
  staged.resolve();
  await assert.rejects(updating, /could not be added/);
  assert.deepEqual(steps, ['install']);
  assert.deepEqual(controller.getSnapshot().workspace.sessions, [previous]);
  assert.deepEqual(controller.getSnapshot().workspace.pins?.at(-1), previous);
  assert.deepEqual(discarded, [next.id]);
  assert.deepEqual(navigation, []);
});

test('an accepted update transfers the stage and releases the previous runtime', async t => {
  const {actions, controller, discarded, navigation, staged} = await fixture(t, true);
  staged.resolve();
  const steps: string[] = [];
  assert.equal(await actions.checkPublishedUpdate(previous, new AbortController().signal, approve, approve,
    false, 'home', next.eventId, step => steps.push(step)), true);
  assert.deepEqual(steps, ['install', 'launch']);
  assert.deepEqual(controller.getSnapshot().workspace.sessions, [next]);
  assert.deepEqual(controller.getSnapshot().workspace.pins?.at(-1), next);
  assert.deepEqual(discarded, [previous.id]);
  assert.deepEqual(navigation, ['position', 'progress', 'settings']);
  await controller.flush();
});

test('a previously used target keeps both versions and the old workspace intact', async t => {
  const {actions, controller, staged, database, discarded} = await fixture(t, true);
  const owner = registration({publisher: previous.publisher, appId: previous.appId, version: next.version, instanceId: next.id});
  const target = database.bindStorage(owner).port;
  await target.set('saved', 'existing');
  staged.resolve();
  await assert.rejects(actions.checkPublishedUpdate(previous, new AbortController().signal, approve, approve), {code: 'TARGET_RETAINED'});
  assert.deepEqual(controller.getSnapshot().workspace.sessions, [previous]);
  assert.equal((await database.bindWorkspace(owner).port.load())?.snapshot.sessions[0]?.id, previous.id);
  assert.equal(await target.get('saved'), 'existing');
  assert.deepEqual(discarded, [next.id]);
});

test('a newly pinned card supplies the migration source after a previous selection was closed', async t => {
  const {actions, controller, staged, database} = await fixture(t, true);
  const owner = registration({publisher: previous.publisher, appId: previous.appId, version: previous.version, instanceId: previous.id});
  const oldVersion = '1'.repeat(64);
  const app = database.bindApp(owner).port;
  await app.selectInitialVersion(oldVersion);
  const historical = database.bindStorage({...owner, version: oldVersion}).port;
  await historical.set('name', 'older selection');
  await database.bindStorage(owner).port.set('name', 'current card');
  staged.resolve();
  assert.equal(await actions.checkPublishedUpdate(previous, new AbortController().signal, approve, approve), true);
  assert.equal(controller.getSnapshot().workspace.sessions[0]?.id, next.id);
  assert.equal(await app.selectedVersion(), next.version);
  // The update keeps the replaced card's copy. The older selection goes with it.
  assert.equal(await database.bindStorage(owner).port.get('name'), 'current card');
  assert.equal(await historical.get('name'), null);
  assert.equal(await database.bindStorage({...owner, version: next.version, instanceId: next.id}).port.get('name'), 'current card');
});
