import assert from 'node:assert/strict';
import test from 'node:test';
import { bundledUXDescriptor } from './fixtures.ts';
import { MAX_LOADED_VIEWS } from './workspace-activity.ts';
import { WorkspaceViews, type IdleWork } from './workspace-views.ts';
import { emptyWorkspace, focusNapplet, openNapplet, showOverview, type NappletDescriptor } from './workspace.ts';

function fullWorkspace() {
  let workspace = emptyWorkspace();
  const views = new WorkspaceViews(workspace);
  for (let i = 1; i <= MAX_LOADED_VIEWS; ++i) {
    workspace = openNapplet(workspace, bundledUXDescriptor(i));
    views.update(workspace);
  }
  return {workspace, views};
}

test('the ninth open releases the least recently visited eligible view and preserves its card and version', () => {
  const {workspace, views} = fullWorkspace();
  const [first, second, third] = workspace.sessions;
  const saved = new Set([first.id, second.id, third.id]);
  const reclaimed: string[] = [];
  views.bind({canSuspend: session => saved.has(session.id), trySuspend: session => {
    if (!saved.delete(session.id)) return false;
    reclaimed.push(session.id);
    return true;
  }});
  const refocused = focusNapplet(workspace, first.id);
  views.update(refocused);
  const ninth = bundledUXDescriptor(9);
  assert.equal(views.canLoadView([]), true);
  assert.deepEqual(reclaimed, []);
  assert.equal(views.admitView(ninth.id), true);
  const next = openNapplet(refocused, ninth);
  views.update(next);
  assert.deepEqual(reclaimed, [second.id]);
  assert.equal(next.sessions[1], second);
  assert.equal(next.sessions.length, 9);
  assert.equal(views.getSnapshot().size, MAX_LOADED_VIEWS);
  assert.equal(views.getSnapshot().has(second.id), false);
  views.update(focusNapplet(next, second.id));
  assert.deepEqual(reclaimed, [second.id, third.id]);
  assert.equal(views.getSnapshot().has(second.id), true);
  assert.equal(views.getSnapshot().size, MAX_LOADED_VIEWS);
});

test('a new host operation can invalidate a preflight without discarding a view', () => {
  const {workspace, views} = fullWorkspace();
  const original = views.getSnapshot();
  const background = workspace.sessions[0].id;
  views.bind({canSuspend: session => session.id === background, trySuspend: () => false});
  assert.equal(views.canLoadView([]), true);
  assert.equal(views.admitView('new-card'), false);
  assert.equal(views.getSnapshot(), original);
  assert.equal(views.admitView(workspace.focusedId!), true);
  assert.equal(views.getSnapshot(), original);
});

test('memory pressure preserves the selected source and unknown work, including in overview', () => {
  const {workspace, views} = fullWorkspace();
  const [first, second] = workspace.sessions;
  const selected = workspace.focusedId!;
  const saved = new Set([first.id, second.id, selected]);
  const inspected: string[] = [];
  views.bind({canSuspend: session => saved.has(session.id), trySuspend: session => {
    inspected.push(session.id);
    return saved.delete(session.id);
  }});
  views.update(showOverview(workspace));
  views.trimBackground();
  assert.equal(inspected.includes(selected), false);
  assert.deepEqual([...views.getSnapshot()], workspace.sessions.slice(2).map(session => session.id));
  assert.equal(workspace.sessions.length, 8);
  views.update(focusNapplet(workspace, first.id));
  assert.equal(views.getSnapshot().has(first.id), true);
  assert.equal(views.getSnapshot().has(second.id), false);
});

/** A guard whose cards hold the given work. Cards left out must stay loaded. */
function holding(work: Record<string, IdleWork>, checkpoints: string[] = []) {
  const released: string[] = [];
  return {released, guard: {
    canSuspend: (session: NappletDescriptor) => checkpoints.includes(session.id),
    trySuspend: (session: NappletDescriptor) => checkpoints.includes(session.id) && released.push(session.id) > 0,
    idle: (session: NappletDescriptor) => work[session.id] ?? null,
    release: (session: NappletDescriptor) => released.push(session.id) > 0,
  }};
}

test('room comes from the card with the least to lose, and unsaved work is never unloaded', () => {
  const {workspace, views} = fullWorkspace();
  const [dirty, unknown, clean, saved, empty] = workspace.sessions.map(session => session.id);
  const {released, guard} = holding({[unknown]: 'unknown', [clean]: 'clean', [empty]: 'empty'}, [saved]);
  views.bind(guard);
  let state = workspace;
  for (let number = 9; number <= 13; ++number) {
    state = openNapplet(state, bundledUXDescriptor(number));
    views.update(state);
  }
  assert.deepEqual(released, [empty, saved, clean, unknown]);
  assert.equal(views.getSnapshot().has(dirty), true);
  assert.equal(views.getSnapshot().has(state.focusedId!), false, 'The thirteenth card waits');
  assert.equal(views.canLoadView([]), false);
  views.bind(holding({[dirty]: 'clean'}).guard);
  assert.equal(views.canLoadView([]), true);
  views.retry();
  assert.equal(views.getSnapshot().has(state.focusedId!), true, 'It loads as soon as an answer makes room');
});

test('the first return to an unloaded card says that it was reloaded, and whether work may be lost', () => {
  const {workspace, views} = fullWorkspace();
  const [unknown, clean, saved, empty] = workspace.sessions.map(session => session.id);
  views.bind(holding({[unknown]: 'unknown', [clean]: 'clean', [empty]: 'empty'}, [saved]).guard);
  let state = workspace;
  for (let number = 9; number <= 12; ++number) views.update(state = openNapplet(state, bundledUXDescriptor(number)));
  const late = state.sessions.slice(4).map(session => session.id);
  views.bind(holding(Object.fromEntries(late.map(id => [id, 'empty']))).guard);
  const visit = (id: string) => { views.update(state = focusNapplet(state, id)); return views.getReloaded(); };
  assert.equal(views.getReloaded(), null);
  assert.deepEqual(visit(unknown), {sessionId: unknown, mayHaveLostWork: true});
  views.update(showOverview(state));
  assert.equal(views.getReloaded()?.sessionId, unknown, 'Looking at all napplets does not answer the notice');
  assert.deepEqual(visit(clean), {sessionId: clean, mayHaveLostWork: false});
  views.dismissReloaded();
  assert.equal(views.getReloaded(), null);
  assert.equal(visit(saved), null, 'A restored draft reports its own progress');
  assert.equal(visit(empty), null);
  assert.equal(visit(unknown), null, 'Only the first return is a reload');
});

test('memory pressure risks unknown work only when nothing else can be released, one card at a time', () => {
  const {workspace, views} = fullWorkspace();
  const [first, second, clean] = workspace.sessions.map(session => session.id);
  const {released, guard} = holding({[first]: 'unknown', [second]: 'unknown', [clean]: 'clean'});
  views.bind(guard);
  views.trimBackground();
  assert.deepEqual(released, [clean]);
  views.trimBackground();
  assert.deepEqual(released, [clean, first]);
});
