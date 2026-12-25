import assert from 'node:assert/strict';
import test from 'node:test';
import {nearbyAttempt, routeReady} from './nearby-attempt.ts';
import type {Directory} from './nearby-model.ts';

test('dismissing a reused link leaves the session untouched', () => {
  const closed: string[] = [];
  const search = nearbyAttempt(() => true, async session => { closed.push(session); }, () => assert.fail());
  assert.equal(search.owns('other'), false);
  search.cancel();
  assert.deepEqual(closed, []);
});

test('a mismatch or dismissal before native startup closes only the owned search', () => {
  for (const before of [true, false]) {
    const closed: string[] = [];
    const search = nearbyAttempt(() => true, async session => { closed.push(session); }, () => assert.fail());
    if (before) search.cancel();
    search.claim('mine');
    search.cancel();
    search.cancel();
    assert.equal(search.signal.aborted, true);
    assert.deepEqual(closed, ['mine']);
  }
});

test('a stale document cannot keep a search that completed after switching guests', () => {
  const closed: string[] = [];
  let active = true;
  const search = nearbyAttempt(() => active, async session => { closed.push(session); }, () => assert.fail());
  active = false;
  search.claim('mine');
  assert.equal(search.isCurrent(), false);
  assert.deepEqual(closed, ['mine']);
});

const peer = {peerKey: 'peer', name: 'A', nickname: '', link: 'proximity', session: 'session'} as const;
const link = {phase: 'connected', session: 'session', peerKey: 'peer', code: '', detail: ''} as const;
const directory = {nearbyEnabled: true, proximityAvailable: true, peers: [peer]} as Directory;

test('only the exact verified route returns to the guest, once, preserving the link', () => {
  for (const session of ['session', 'stale']) {
    const closed: string[] = [];
    let returned = 0;
    const search = nearbyAttempt(() => true, async id => { closed.push(id); }, () => { returned++; });
    search.claim(session);
    search.finish({...directory, peers: []}, link);
    assert.equal(returned, 0);
    search.finish(directory, link);
    search.finish(directory, link);
    search.cancel();
    assert.equal(returned, session === 'session' ? 1 : 0);
    assert.deepEqual(closed, session === 'session' ? [] : ['stale']);
  }
});

test('only the verified proximity peer in the enabled catalog completes pairing', () => {
  assert.equal(routeReady(directory, link), true);
  assert.equal(routeReady(directory, {...link, phase: 'confirm'}), false);
  assert.equal(routeReady(directory, {...link, peerKey: 'another'}), false);
  assert.equal(routeReady(directory, {...link, session: 'stale'}), false);
  assert.equal(routeReady({...directory, nearbyEnabled: false}, link), false);
  assert.equal(routeReady({...directory, proximityAvailable: false}, link), false);
  assert.equal(routeReady({...directory, peers: []}, link), false);
  assert.equal(routeReady({...directory, peers: [{...peer, link:'local'}]}, link), false);
});
