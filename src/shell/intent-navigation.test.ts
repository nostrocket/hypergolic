import { test } from 'node:test';
import assert from 'node:assert/strict';
import { intentCaller, recordIntentFocus, returnFromIntent } from './intent-navigation.ts';
import { closeNapplet, emptyWorkspace, focusNapplet, openNapplet, restoreWorkspace, showOverview, snapshotWorkspace, type Workspace } from './workspace.ts';
import { showHome } from './pins.ts';

function sessions() {
  return ['one', 'two', 'three'].reduce((state, id) => openNapplet(state, {
    id, title: 'Same title', publisher: 'bundled', appId: 'reader', version: 'a'.repeat(64), source: 'bundled',
  }), emptyWorkspace());
}
function handoff(before: Workspace, target: string, source = before.focusedId!) {
  return recordIntentFocus(before, focusNapplet(before, target), source, target);
}
test('Back returns through a chain by exact session even when all titles match', () => {
  const first = handoff(sessions(), 'two');
  const second = handoff(first, 'one');
  assert.equal(intentCaller(second)?.id, 'two');
  const back = returnFromIntent(second);
  assert.equal(back.focusedId, 'two'); assert.equal(intentCaller(back)?.id, 'three');
  assert.equal(intentCaller(returnFromIntent(back)), undefined);
  assert.equal(returnFromIntent(back).focusedId, 'three');
  assert.equal(intentCaller(handoff(second, 'three')), undefined);
});
test('manual entry, close, relaunch, or a stale source cannot leave a return link', () => {
  const sent = handoff(sessions(), 'two');
  for (const outside of [focusNapplet(sent, 'one'), focusNapplet(sent,'two'), showHome(sent), showOverview(sent),
    closeNapplet(sent, 'three'), closeNapplet(sent, 'two'), handoff(sent, 'one', 'missing'),
    handoff(sent, 'one', 'three'), handoff(showOverview(sent), 'one'), restoreWorkspace(snapshotWorkspace(sent))]) {
    assert.equal(intentCaller(outside), undefined);
    assert.equal(returnFromIntent(outside), outside);
  }
  const removed = {...sent, sessions: sent.sessions.filter(s => s.id !== 'three')};
  assert.equal(returnFromIntent(removed), removed);
  assert.equal(intentCaller(handoff(sent, 'two'))?.id, 'three');
});
