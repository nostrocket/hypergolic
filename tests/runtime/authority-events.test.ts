import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {AUTHORITY_FALLBACK_MS, authorityEvents, bindAuthorityEvents, createAuthorityEvents} from '../../src/runtime/authority-events.ts';
import {CapabilityReadAdmission} from '../../src/runtime/capability-read-admission.ts';
import {cvmDirectoryReply} from '../../src/cvm/cvm-directory-broker.ts';
import {CVM_DIRECTORY_READ} from '../../src/cvm/cvm-directory-bridge.ts';
import {RequestHistory} from '../../src/runtime/request-history.ts';

const untilAborted = (signal: AbortSignal) => new Promise<never>((_resolve, reject) => {
  signal.addEventListener('abort', () => reject(new Error('aborted')), {once: true});
});

test('waiting and active reads stop on the event, and idle reads do not poll', async t => {
  t.mock.timers.enable({apis: ['setInterval']});
  let live = true, checks = 0, started = 0;
  const active = () => {checks++; if (!live) throw new Error('revoked');};
  const admission = new CapabilityReadAdmission();
  const reads = Array.from({length: 4}, () => admission.schedule(active, signal => {started++; return untilAborted(signal);}));
  const settled = Promise.allSettled(reads);
  assert.equal(started, 2);
  checks = 0;
  t.mock.timers.tick(AUTHORITY_FALLBACK_MS - 1);
  assert.equal(checks, 0);
  live = false;
  authorityEvents.changed();
  assert.deepEqual((await settled).map(result => result.status), Array(4).fill('rejected'));
  assert.equal(started, 2);
  checks = 0;
  t.mock.timers.tick(10 * AUTHORITY_FALLBACK_MS);
  assert.equal(checks, 0);
});

test('one fallback timer covers every owner when an event is missed', async t => {
  t.mock.timers.enable({apis: ['setInterval']});
  const timers = t.mock.method(globalThis, 'setInterval');
  let live = true;
  const active = () => {if (!live) throw new Error('revoked');};
  const reads = [new CapabilityReadAdmission(), new CapabilityReadAdmission()].map(owner => owner.run(active, untilAborted));
  const settled = Promise.allSettled(reads);
  assert.equal(timers.mock.callCount(), 1);
  live = false;
  t.mock.timers.tick(AUTHORITY_FALLBACK_MS);
  assert.deepEqual((await settled).map(result => result.status), ['rejected', 'rejected']);
});

test('a failing or removed check cannot stop the others', () => {
  const events = createAuthorityEvents(), seen: string[] = [];
  const first = events.watch(() => {seen.push('first'); second(); throw new Error('cleanup failed');});
  const second = events.watch(() => seen.push('second'));
  const third = events.watch(() => seen.push('third'));
  events.changed();
  assert.deepEqual(seen, ['first', 'third']);
  first(); first(); third();
  events.changed();
  assert.deepEqual(seen, ['first', 'third']);
});

test('native, account and open-card changes each send one event until released', () => {
  const listeners = () => {
    const set = new Set<() => void>();
    return {set, subscribe(listener: () => void) {set.add(listener); return () => {set.delete(listener);};}, fire() {for (const listener of [...set]) listener();}};
  };
  const native = listeners(), identity = listeners(), cards = [listeners(), listeners()];
  let session = 0, events = 0;
  type Identity = Parameters<typeof bindAuthorityEvents>[0];
  const release = bindAuthorityEvents({subscribe: identity.subscribe,
    getSnapshot: () => ({session: {workspace: cards[session]}})} as unknown as Identity,
  {addListener: (name, listener) => {assert.equal(name, 'onAuthorityChanged'); return {remove: native.subscribe(listener)};}},
  {changed: () => {events++;}});
  const sent = (action: () => void) => {const before = events; action(); return events - before;};
  assert.equal(sent(native.fire), 1);
  assert.equal(sent(cards[0]!.fire), 1);
  session = 1;
  assert.equal(sent(identity.fire), 1);
  assert.equal(sent(cards[0]!.fire), 0);
  assert.equal(sent(cards[1]!.fire), 1);
  release();
  assert.equal(sent(() => {native.fire(); identity.fire(); cards[1]!.fire();}), 0);
});

test('a directory read ends at its own deadline without waiting for the fallback', async () => {
  const request = {type: CVM_DIRECTORY_READ, id: 'late', timeoutMs: 200, operation: {type: 'cvm.registry.has', id: 'late', selector: {schemaHash: 'a'.repeat(64)}}};
  let aborted = 0;
  const queries = {query: (_filters: unknown, signal: AbortSignal) => {
    signal.addEventListener('abort', () => {aborted = performance.now();}, {once: true});
    return untilAborted(signal);
  }} as unknown as Parameters<typeof cvmDirectoryReply>[1];
  const start = performance.now();
  const reply = JSON.parse((await cvmDirectoryReply(request, queries, new RequestHistory(8), new CapabilityReadAdmission(), () => {}))!);
  assert.equal(reply.error, 'relay timeout');
  assert.ok(aborted - start < AUTHORITY_FALLBACK_MS / 2, `${aborted - start} ms`);
});

test('both native hosts declare the event and send it from each lease owner', async () => {
  const host = (path: string) => readFile(`modules/napplet-host/${path}`, 'utf8');
  const android = 'android/src/main/java/org/nostrocket/hypergolic/host';
  for (const [module, transports, call] of [
    [`${android}/NappletHostModule.kt`, ['Capability', 'Approval', 'RelaySubscription'].map(name => `${android}/${name}Transport.kt`), 'AuthorityEvents.changed()'],
    ['ios/NappletHostModule.swift', ['Capability', 'Approval', 'RelaySubscription'].map(name => `ios/${name}Transport.swift`), 'AuthorityEvents.shared.changed()'],
  ] as const) {
    const source = await host(module);
    assert.match(source, /Events\([^)]*"onAuthorityChanged"/);
    for (const transport of transports) assert.ok((await host(transport)).includes(call), transport);
  }
});
