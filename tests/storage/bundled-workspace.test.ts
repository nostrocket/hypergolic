import test from 'node:test';
import assert from 'node:assert/strict';
import { finalizeEvent } from 'nostr-tools/pure';
import { loadEmbeddedTestArtifact } from '../../src/napplets/embedded-test-fixture.ts';
import { descriptorForPublishedArtifact } from '../../src/napplets/published-host-input.ts';
import { openShellDatabase } from '../../src/storage/database.ts';
import { verifyArtifact, verifyManifest } from '../../src/napplets/verified-artifact.ts';
import { isDiscoveryEntry } from '../../src/napplets/discovery-entry.ts';
import { assertBundledWorkspace, assertWorkspaceAvailability, bundledDescriptor, resolveBundledSession, initialTestWorkspace } from '../../src/shell/fixtures.ts';
import { emptyWorkspace, openNapplet, snapshotWorkspace, type NappletDescriptor } from '../../src/shell/workspace.ts';
import { openWorkspaceController } from '../../src/storage/workspace-controller.ts';
import { registration, setup } from './harness.ts';

test('bundled admission accepts the exact shipped fixture and explicit empty workspace', () => {
  assert.doesNotThrow(() => assertBundledWorkspace(initialTestWorkspace()));
  assert.doesNotThrow(() => assertBundledWorkspace(emptyWorkspace()));
});
test('stored descriptor cannot substitute its source, publisher, content version or identity', () => {
  const state = initialTestWorkspace();
  for (const patch of [{source:'published' as const}, {publisher:'ff'.repeat(32)}, {version:'ff'.repeat(32)}, {appId:'other'}, {id:'ux-lab-0'}, {id:'ux-lab-9007199254740992'}, {title:'Other name'}]) {
    assert.throws(() => assertBundledWorkspace({...state,sessions:[{...state.sessions[0]!,...patch}]}), /Unavailable saved napplet/);
  }
});

test('source-aware availability accepts a strict published pin without resolving it as bundled', () => {
  const published: NappletDescriptor = { id: '58274370-ec8f-4058-a4cc-b63e7e75ca4b',
    title: 'Test Napplet', publisher: 'a'.repeat(64), appId: 'test-napplet', version: 'b'.repeat(64),
    source: 'published', eventId: 'c'.repeat(64) };
  assert.doesNotThrow(() => assertWorkspaceAvailability({ ...emptyWorkspace(), sessions: [published] }));
  assert.throws(() => assertBundledWorkspace({ ...emptyWorkspace(), sessions: [published] }), /Unavailable saved napplet/);
});

test('a verified snapshot saves through workspace availability and restores the exact pin from disk', async t => {
  const { database, sqlite } = await setup(t);
  const { htmlHash, htmlBytes } = await loadEmbeddedTestArtifact();
  const secret = new Uint8Array(32); secret[31] = 9;
  const signed = finalizeEvent({ kind: 5129, created_at: 1_800_000_000, content: 'Snapshot workspace test',
    tags: [['x', htmlHash], ['title', 'Snapshot']] }, secret);
  const manifest = await verifyManifest({ kind: 5129, eventId: signed.id }, signed);
  const artifact = await verifyArtifact(manifest, htmlBytes);
  const descriptor = descriptorForPublishedArtifact(artifact, '58274370-ec8f-4058-a4cc-b63e7e75ca4b');
  const owner = registration();
  const binding = database.bindWorkspace(owner);
  const controller = await openWorkspaceController(binding, initialTestWorkspace, assertWorkspaceAvailability);
  const opened = openNapplet(controller.getSnapshot().workspace, descriptor);
  controller.change(opened);
  await controller.flush();
  assert.equal(controller.getSnapshot().error, null);
  assert.deepEqual((await binding.port.load())?.snapshot, snapshotWorkspace(opened));

  await database.close();
  const reopened = await openShellDatabase(sqlite, 'ios');
  const restored = await openWorkspaceController(reopened.bindWorkspace(owner), () => { throw Error('do not reseed'); }, assertWorkspaceAvailability);
  assert.deepEqual(restored.getSnapshot().workspace, opened);

  const workspaceWith = (patch: Partial<NappletDescriptor>) => ({ ...opened, sessions: [{ ...descriptor, ...patch }] });
  for (const patch of [
    { eventId: 'f'.repeat(64) }, { eventId: undefined },
    { appId: ' 5129:named-napplet' }, { appId: descriptor.appId + '\n' },
    { appId: ' snapshot:' + artifact.manifest.eventId }, { source: 'bundled' as const },
  ]) assert.throws(() => assertWorkspaceAvailability(workspaceWith(patch)), /Unavailable saved napplet/);
  assert.doesNotThrow(() => assertWorkspaceAvailability(workspaceWith({ appId: '5129:' + artifact.manifest.eventId })));
});

test('published workspace descriptors reject changed pins, identity fields and unbounded metadata', () => {
  const published: NappletDescriptor = { id: '58274370-ec8f-4058-a4cc-b63e7e75ca4b',
    title: 'Test Napplet', publisher: 'a'.repeat(64), appId: 'test-napplet', version: 'b'.repeat(64),
    source: 'published', eventId: 'c'.repeat(64) };
  for (const patch of [
    { id: '58274370-ec8f-4058-04cc-b63e7e75ca4b' },
    { id: '58274370-ec8f-1058-a4cc-b63e7e75ca4b' },
    { publisher: 'A'.repeat(64) }, { publisher: 'a'.repeat(63) },
    { version: 'v'.repeat(64) }, { version: 'b'.repeat(63) },
    { eventId: 'C'.repeat(64) }, { eventId: undefined },
    { appId: '' }, { appId: ' test-napplet' }, { appId: `bad\u0000id` }, { appId: 'a'.repeat(256) },
    { title: '' }, { title: 'n'.repeat(129) }, { title: '💫'.repeat(33) },
  ]) assert.throws(() => assertWorkspaceAvailability({ ...emptyWorkspace(), sessions: [{ ...published, ...patch }] }), /Unavailable saved napplet/);
});

for (const version of [
  '4287dd0cd25f4e6bfcf5ccb042e2dbd3694cf6cc52fe22bcd33016879f6fc246',
  'c3a7144af9459c516f07ef1732913d7edc3d059fc6a2e489f3e3bb33c2350337',
  'd580bdedb19857d66a4b5f2928016c3f756960f42e56f7d98f8fb98df90f1653',
  'b2e82836a27baa8c5556408a1d4e0c23b8d0d14e748e1f0113ce0a5959fe0e5e',
]) test(`NAP Support at ${version.slice(0, 8)} restores under the current packaged authority`, async t => {
  const {database} = await setup(t);
  const current = bundledDescriptor('nap-support', 4, '58274370-ec8f-4058-a4cc-b63e7e75ca4b');
  assert.deepEqual(resolveBundledSession({...current, version: '397397607b5ee29b59a024b9c223095720a62857f162f9c883b28cec0f6ea47b'}), resolveBundledSession(current));
  const previous = {...current, version};
  const original = openNapplet(initialTestWorkspace(), previous);
  const binding = database.bindWorkspace(registration());
  await binding.port.save(snapshotWorkspace(original), null);
  const controller = await openWorkspaceController(binding, () => {throw Error('do not replace retained workspace');}, assertWorkspaceAvailability);
  assert.deepEqual(controller.getSnapshot().workspace, original);
  assert.deepEqual(resolveBundledSession(previous), resolveBundledSession(current));
  assert.deepEqual(resolveBundledSession(previous).domains, ['link', 'theme']);
  assert.deepEqual((await binding.port.load())?.snapshot, snapshotWorkspace(original));
  for (const patch of [{version:'a'.repeat(64)}, {publisher:'bundled-unsigned-peer'}, {appId:'state-lab'},
    {source:'published' as const}, {eventId:'b'.repeat(64)}, {title:'Other 4'}]) {
    assert.throws(() => resolveBundledSession({...previous,...patch}), /Unavailable saved napplet/);
  }
  const other = {...bundledDescriptor('state-lab', 4), version: previous.version};
  assert.throws(() => resolveBundledSession(other), /Unavailable saved napplet/);
});

for (const version of [
  '10acb5192d626ca5b73a48a4067c62964ffc8fed69a6b40216fb1b0f178fb743',
  'd090578d980c6b5eae07bc6ff1d17484eafdf478266caeddbd24c3958d163e2b',
  '013ae4e8a8ca58bf29f684f3acdde671cb95985cc28f8122c5f8bb776dcae5e8',
  '1b9f4d2e499b93fd40ee93e726514461913ba1f7518e06d19b5b6dba2a7f3ff7',
  '1ce8c075ced201b946663d4dff552c279ad220f713ee31c6978071ed127c1178',
  '3f4fa666ad26dcdcc749dfd8d49d112317c21f16df1044beea9ee5993031c8c2',
  '62da6d87e3ffce98eeacb43c113f4896ed4b8d544790da21e8852e7545f6a098',
  '27b942464ddf6fbb2479922acc06e33bc0926edfff36dd8f2d55336380836fda',
  '2b78ae100e81888b746058917fee9bf14d9f3c843441eae419240077a79c5703',
  '141fc8164afafc4dbee6f781fa8316c4dcdc4de46485eec81ef095bbe448ce82',
  'beedd15987c54107612ed736a1118097c20838fb46dd45381c745b1e79f09f8e',
  'c19ed96d4b7e1ea3cd6ac57b447fff9521bceaa2723e7e8d7dc4c2dd58049a13',
  '1360132bc9b4ea9a29ce5d4783ce04b862d776fbc214d2083186fb228267d7ed',
  '6eb956ead5bc710d70c3511715bf1dab281314d4979ff4bd99d9d1785176655c',
  'ec8f1cb8dddca04865f59105f86e6b9741e4e2d6c1f3cab586bcaf48645fae0a',
  '54f25dd032cb8916b526f0a55888fdfd0fc9e685d622a112cd760424dc32c6ce',
  '22db52917f948a8f7285c51bb4ed93fd926449536a260d42752b3a076db187b2',
  'acabf035e0e8609208511343376865f8cb1c19fc4fa5a29dfd280b1e83fe8c0d',
  '0c78c333bc9f5f1b5537958688a7a0e692dc784efd5d07799be94bf1a2b9f522',
  '53ec892d92d3dd61689f834cd413d24867e226a555ef4644183cd96f33455e4b',
]) test(`the bundled Discover card at ${version.slice(0, 8)} restores under the current packaged authority`, async t => {
  const {database} = await setup(t);
  const instance = '58274370-ec8f-4058-a4cc-b63e7e75ca4b';
  const previous: NappletDescriptor = {id: 'napplet-discovery-' + instance, title: 'Discover',
    appId: 'napplet-discovery', publisher: 'bundled-unsigned-fixture', source: 'bundled', version};
  const current = bundledDescriptor('napplet-discovery', 1, instance);
  assert.notEqual(current.version, previous.version);
  const original = openNapplet(initialTestWorkspace(), previous);
  const binding = database.bindWorkspace(registration());
  await binding.port.save(snapshotWorkspace(original), null);
  const controller = await openWorkspaceController(binding, () => {throw Error('do not replace retained workspace');}, assertWorkspaceAvailability);
  assert.deepEqual(controller.getSnapshot().workspace, original);
  assert.deepEqual((await binding.port.load())?.snapshot, snapshotWorkspace(original));
  assert.equal(isDiscoveryEntry(previous), true);
  assert.deepEqual(resolveBundledSession(previous), resolveBundledSession(current));
  assert.deepEqual(resolveBundledSession(previous).domains, ['relay', 'resource', 'theme', 'link', 'lists']);

  for (const patch of [{version:'a'.repeat(64)}, {publisher:'bundled-unsigned-peer'}, {appId:'state-lab'},
    {source:'published' as const}, {eventId:'b'.repeat(64)}, {title:'Other'}]) {
    assert.throws(() => resolveBundledSession({...previous,...patch}), /Unavailable saved napplet/);
  }
  assert.throws(() => resolveBundledSession({...bundledDescriptor('state-lab', 4),version:previous.version}), /Unavailable saved napplet/);
});

test('a retired bundled version stays removable without gaining runtime authority', async t => {
  const {database} = await setup(t);
  const retired = {...bundledDescriptor('nap-support', 2), version: 'a'.repeat(64)};
  const original = openNapplet(initialTestWorkspace(), retired);
  const binding = database.bindWorkspace(registration());
  await binding.port.save(snapshotWorkspace(original), null);
  const controller = await openWorkspaceController(binding, emptyWorkspace, assertWorkspaceAvailability);
  assert.deepEqual(controller.getSnapshot().workspace, original);
  assert.throws(() => resolveBundledSession(retired), /Unavailable saved napplet/);
  controller.change(initialTestWorkspace());
  await controller.flush();
  assert.deepEqual(controller.getSnapshot().workspace, initialTestWorkspace());
});
