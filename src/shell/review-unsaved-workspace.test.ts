import test from 'node:test';
import assert from 'node:assert/strict';
import {openWorkspaceController} from '../storage/workspace-controller.ts';
import {registration, setup as openStorage} from '../../tests/storage/harness.ts';
import {open} from '../../tests/review-screens/harness.mts';
import {emptyWorkspace, openNapplet, type NappletDescriptor} from './workspace.ts';

const card: NappletDescriptor = {id: 'notes', title: 'Notes', publisher: '02'.repeat(32), appId: 'notes', version: '03'.repeat(32),
  source: 'published', eventId: '04'.repeat(32)};

/** The real controller on a real database, whose saves fail with `message` until `works()`. */
async function setup(t: Parameters<typeof open>[0], message: string) {
  const {sqlite, database} = await openStorage(t);
  const controller = await openWorkspaceController(database.bindWorkspace(registration()), emptyWorkspace, () => {});
  const screen = await open(t, 'WorkspaceEntry', {controller, identity: {npub: 'npub1test'}, epoch: 0});
  sqlite.onStep = sql => { if (sql.startsWith('UPDATE workspaces')) throw Error(message); };
  const settle = () => screen.act(() => controller.flush());
  const change = async () => { await screen.act(() => controller.change(openNapplet(emptyWorkspace(), card))); await settle(); };
  return {controller, database, screen, settle, change, works: () => { sqlite.onStep = undefined; }};
}

test('a failed save shows Not saved with Retry, and nothing covers the workspace', async t => {
  const {controller, screen, settle, change, works} = await setup(t, 'TEST ONLY raw diagnostic');
  assert.equal(screen.text(), '');
  await change();
  assert.match(screen.text(), /^Not saved\. Your latest changes to Home and open napplets will be lost if the app closes\./);
  assert.doesNotMatch(screen.text(), /raw diagnostic/);
  assert.equal(controller.getSnapshot().workspace.focusedId, 'notes');
  await screen.press('Retry saving'); await settle();
  assert.match(screen.text(), /^Not saved/, 'The notice stays while saving still fails');
  works();
  await screen.press('Retry saving'); await settle();
  assert.equal(screen.text(), '');
});

test('a full disk is named', async t => {
  const {screen, change} = await setup(t, 'Error code 13: database or disk is full');
  await change();
  assert.match(screen.text(), /out of storage\. Free up some space, then retry\./);
  assert.deepEqual(screen.names(), ['Retry saving']);
});

test('when saving cannot continue, the notice asks for a restart and offers no Retry', async t => {
  const {database, screen, change, works} = await setup(t, '');
  works();
  const other = database.bindWorkspace(registration()).port;
  await other.save((await other.load())!.snapshot, 0);
  await change();
  assert.match(screen.text(), /Copy any work you need from your napplets, then restart the app\./);
  assert.deepEqual(screen.names(), []);
});
