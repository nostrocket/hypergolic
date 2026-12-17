import assert from 'node:assert/strict';
import test from 'node:test';
import {packagedEntries} from '../../src/napplets/packaged-entries.ts';
import type {PublishedSessionDependencies} from '../../src/napplets/published-session.ts';
import {defaultTasks, packagedChoices} from '../../src/routing/default-tasks.ts';
import {createRoutingSettings} from '../../src/routing/routing-settings.ts';
import {createRuntimeOwner} from '../../src/runtime/runtime-owner.ts';
import {publishedSettingsActions} from '../../src/shell/published-settings-actions.ts';
import {emptyWorkspace} from '../../src/shell/workspace.ts';
import {openWorkspaceController} from '../../src/storage/workspace-controller.ts';
import {setup as routingHarness, user} from '../routing/harness.ts';
import {NativeLeases} from '../runtime/native-leases.ts';
import {setup} from '../storage/harness.ts';

test('Default Napplets opens the included Profile through Settings and registers it only after consent', async t => {
  const {database, sqlite} = await setup(t);
  const routing = await routingHarness(t);
  const authority = {user, epoch:0, assertActive() {}};
  const controller = await openWorkspaceController(database.bindWorkspace(authority), emptyWorkspace, () => {});
  const identity = {
    sessionAuthority: () => authority,
    getSnapshot: () => ({session:{epoch:0, workspace:controller}}),
  } as unknown as PublishedSessionDependencies['identity'];
  const settings = createRoutingSettings(identity, routing.native, routing.catalog, routing.broker, undefined, packagedEntries);
  const signal = new AbortController().signal;
  const tasks = () => settings.list().then(snapshot => defaultTasks(snapshot, choices));
  const choices = await packagedChoices(settings.packaged!, signal);
  const profile = async () => (await tasks()).find(task => task.role === 'profile')!;
  const choice = (await profile()).packaged[0]!;
  assert.equal(choice.appId, 'profile');
  assert.equal((await profile()).selected, undefined);

  let staged = 0, reviews = 0, network = 0;
  const native = Object.assign(new NativeLeases(), {
    registerPublishedSession: () => true, beginPublishedArtifact: () => 'upload',
    appendPublishedArtifact: () => true, finishPublishedArtifact: () => { staged++; return 'a'.repeat(64); },
    cancelPublishedArtifact() {}, revokePublishedSession() {}, revokeAllPublishedArtifacts() {},
  });
  const offline = async () => { network++; throw new Error('Unexpected network request'); };
  const runtime = (includePackage: boolean) => createRuntimeOwner(database, identity, native, undefined, {
    sqlite, native, source:{query:offline, readHtml:offline}, lookupRelays: () => [],
    packaged:includePackage ? packagedEntries : [],
  }, undefined, undefined, undefined, undefined, undefined, routing);
  const workspace = () => controller.getSnapshot().workspace;
  let settingsVisible = true;
  const actions = (owner: ReturnType<typeof runtime>) => publishedSettingsActions({
    runtime:owner, blocked:false, getWorkspace:workspace, change:controller.change,
    position:{set() {}}, progress:{set() {}}, setSettings:visible => { settingsVisible = visible; },
  });
  const approve = async () => { reviews++; return true; };
  await assert.rejects(actions(runtime(false)).openPublished(choice.address, signal, approve, choice.eventId),
    {code:'PUBLISHED_LOAD_FAILED'});
  assert.equal(reviews, 0);

  const owner = runtime(true);
  const {openPublished} = actions(owner);
  await assert.rejects(openPublished(choice.address, signal, async () => { reviews++; return false; }, choice.eventId),
    {stage:'review-cancelled'});
  assert.equal(reviews, 1);
  assert.equal(staged, 0);
  assert.equal(settingsVisible, true);
  assert.equal(workspace().sessions.length, 0);
  assert.equal((await profile()).handlers.length, 0);

  await openPublished(choice.address, signal, async request => {
    assert.equal(request.eventId, choice.eventId);
    assert.equal(request.publisher, choice.publisher);
    assert.ok(request.optionalDomains.includes('intent'));
    return approve();
  }, choice.eventId);
  await controller.flush();
  assert.equal(reviews, 2);
  assert.equal(staged, 1);
  assert.equal(settingsVisible, false);
  const card = workspace().sessions[0]!;
  assert.equal(card.eventId, choice.eventId);
  assert.equal((await profile()).handlers.length, 0);
  const binding = await owner.openPublished(card, signal, async () => assert.fail('Duplicate access review'));
  try {
    const registered = await profile();
    assert.equal(registered.handlers[0]?.eventId, choice.eventId);
    assert.equal(registered.packaged.length, 0);
    assert.equal(registered.selected, undefined);
    await settings.prefer('profile', registered.handlers[0]!);
    assert.equal((await profile()).selected?.publisher, choice.publisher);
    assert.equal(network, 0);
  } finally { binding.revoke(); }
});
