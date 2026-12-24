import test from 'node:test';
import assert from 'node:assert/strict';
import {bundledUXDescriptor} from './fixtures.ts';
import {pinNapplet, showHome} from './pins.ts';
import {clearRecentlyClosed, MAX_CLOSED, recentlyClosed} from './recently-closed.ts';
import {closeNapplet, emptyWorkspace, openNapplet, replacePublishedNapplet, restoreWorkspace, snapshotWorkspace, type NappletDescriptor, type Workspace} from './workspace.ts';
import {decodeSnapshot, encodeSnapshot} from '../storage/codec.ts';
import {openWorkspaceController} from '../storage/workspace-controller.ts';
import {registration, setup as openStorage} from '../../tests/storage/harness.ts';
import {hex, open} from '../../tests/review-screens/harness.mts';

const app = (name: string, version = 1): NappletDescriptor => ({id: `${name}-${version}`, title: name, publisher: hex(2), appId: name,
  version: hex(version), source: 'published', eventId: hex(version + 100)});
const visit = (state: Workspace, item: NappletDescriptor) => closeNapplet(openNapplet(state, item), item.id);
const ids = (state: Workspace) => recentlyClosed(state).map(item => item.id);
const restart = (state: Workspace) => restoreWorkspace(decodeSnapshot(encodeSnapshot(snapshotWorkspace(state))));

test('closed napplets are listed newest first, up to the limit, and survive a restart', () => {
  const names = ['a', 'b', 'c', 'd', 'e', 'f', 'g'];
  const state = restart(names.reduce((current, name) => visit(current, app(name)), emptyWorkspace()));
  assert.deepEqual(ids(state), ['g-1', 'f-1', 'e-1', 'd-1', 'c-1']);
  assert.equal(ids(state).length, MAX_CLOSED);
  assert.deepEqual(recentlyClosed(state)[0], app('g'));
});

test('bundled napplets and napplets still on Home are not listed', () => {
  assert.deepEqual(ids(visit(emptyWorkspace(), bundledUXDescriptor(1))), []);
  assert.deepEqual(ids(visit(pinNapplet(emptyWorkspace(), app('a')), app('a'))), []);
});

test('reopening or pinning an entry removes it for good', () => {
  const state = visit(visit(emptyWorkspace(), app('a')), app('b'));
  assert.deepEqual(ids(restart(openNapplet(state, app('a')))), ['b-1']);
  assert.deepEqual(ids(restart(pinNapplet(state, app('b')))), ['a-1']);
});

test('a newer version from a link, an update and a rollback each replace the older entry', () => {
  const old = app('a'), next = app('a', 2), again = {...old, id: 'a-again'};
  const linked = openNapplet(visit(emptyWorkspace(), old), next);
  assert.deepEqual(ids(linked), []);
  assert.deepEqual(ids(closeNapplet(linked, next.id)), ['a-2']);
  const updated = replacePublishedNapplet(openNapplet(emptyWorkspace(), old), old.id, next);
  assert.deepEqual(ids(closeNapplet(updated, next.id)), ['a-2']);
  assert.deepEqual(ids(closeNapplet(replacePublishedNapplet(updated, next.id, again), again.id)), ['a-again']);
});

test('a workspace saved before this list still opens, and a damaged list is rejected', () => {
  const saved = snapshotWorkspace(emptyWorkspace());
  assert.equal('closed' in saved, false);
  assert.deepEqual(ids(restart(emptyWorkspace())), []);
  for (const closed of [null, 'a', [{}], [app('a'), {...app('a'), id: 'other'}], ['a', 'b', 'c', 'd', 'e', 'f'].map(name => app(name))]) {
    const value = {...saved, closed};
    assert.throws(() => decodeSnapshot(JSON.stringify(value)));
    assert.throws(() => restoreWorkspace(value));
  }
});

test('Home reopens the exact saved card, and Clear empties the stored list', async t => {
  const {database} = await openStorage(t);
  const controller = await openWorkspaceController(database.bindWorkspace(registration()), emptyWorkspace, () => {});
  const now = () => controller.getSnapshot().workspace;
  controller.change(showHome(visit(visit(emptyWorkspace(), app('Notes')), app('Chess'))));
  const opened: NappletDescriptor[] = [];
  const props = () => ({updates: {entries: []}, workspace: now(), disabled: false, onOpen(item: NappletDescriptor) { opened.push(item); },
    onUnpin() {}, onUndo: () => false, onOverview() {}, onDiscover() {}, onAudioOpen() {}, onBackup() {},
    onClearClosed() { controller.change(clearRecentlyClosed(now())); }});
  const screen = await open(t, 'Home', props());
  assert.match(screen.text(), /Recently closed/);
  assert.ok(screen.names().indexOf('Open Chess') < screen.names().indexOf('Open Notes'));
  await screen.press('Open Notes');
  assert.deepEqual(opened, [app('Notes')]);
  await screen.press('Clear recently closed');
  await controller.flush();
  await screen.update(props());
  assert.doesNotMatch(screen.text(), /Recently closed/);
  const stored = await database.bindWorkspace(registration()).port.load();
  assert.equal(stored!.snapshot.closed, undefined);
});
