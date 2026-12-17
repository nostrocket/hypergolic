import {createRelayReadQueue} from '../../src/network/relay-read-queue.ts';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test, { type TestContext } from 'node:test';
import { naddrEncode } from 'nostr-tools/nip19';
import { finalizeEvent, getPublicKey, type NostrEvent } from 'nostr-tools/pure';
import { resolvePublishedManifest } from '../../src/napplets/loader.ts';
import { createNativePublishedRelayLookup, type NativePublishedRelayPort } from '../../src/napplets/native-published-relay.ts';

const key = new Uint8Array(32).fill(42);
const address = { kind: 35129 as const, pubkey: getPublicKey(key), identifier: 'deadline-fixture' };
const link = naddrEncode(address);
const indexHash = 'a'.repeat(64);
const aggregateHash = createHash('sha256').update(`${indexHash} /index.html\n`).digest('hex');
function manifest(title: string, created_at: number): NostrEvent {
  return finalizeEvent({ kind: address.kind, created_at, content: '', tags: [
    ['d', address.identifier], ['title', title], ['path', '/index.html', indexHash],
    ['x', aggregateHash, 'aggregate'], ['server', 'https://blossom.example.org/'],
  ] }, key);
}

const earlier = manifest('Earlier', 1);
const later = manifest('Later', 2);
const conflict = manifest('Conflict', 2);
const relays = Array.from({ length: 26 }, (_, index) => `wss://relay-${index}.example.org`);
type Reply = { delay: number; event?: NostrEvent } | 'silent' | 'blocked';
type Scenario = (index: number) => Reply;
type Result = { manifestId: string } | { code: string };

// Advance timers in due-time order. The test yields between ticks for the asynchronous native reply queue.
function mockClock(t: TestContext) {
  const timers = new Map<unknown, { due: number; run: () => void }>();
  let time = 0;
  let id = 0;
  t.mock.method(globalThis, 'setTimeout', (run: () => void, delay: number) => {
    const timerId = ++id;
    timers.set(timerId, { due: time + delay, run });
    return timerId;
  });
  t.mock.method(globalThis, 'clearTimeout', (timerId: unknown) => { timers.delete(timerId); });
  return (delta: number) => {
    const end = time + delta;
    for (const [timerId, timer] of [...timers.entries()].sort((a, b) => a[1].due - b[1].due)) {
      if (timer.due > end) break;
      if (!timers.delete(timerId)) continue;
      time = timer.due;
      timer.run();
    }
    time = end;
  };
}

async function lookup(t: TestContext, selected: readonly string[], scenario: Scenario, discovery = true) {
  const tick = mockClock(t);
  const active = new Map<string, () => void>();
  const attempted: string[] = [];
  let peak = 0, nextId = 0, elapsed = 0, cancelled = 0;
  const port: NativePublishedRelayPort = {
    newInstanceId: () => `00000000-0000-4000-8000-${String(++nextId).padStart(12, '0')}`,
    queryPublishedRelay(id, relay, _wire, sub) {
      attempted.push(relay);
      const reply = scenario(relays.indexOf(relay));
      if (reply === 'blocked') return Promise.reject(new Error('Relay rejected'));
      return new Promise((resolve,reject) => {
        const timer = setTimeout(() => {
          active.delete(id);
          if (reply === 'silent') return;
          const eose = JSON.stringify(['EOSE', sub]);
          resolve(reply.event ? [JSON.stringify(['EVENT', sub, reply.event]), eose] : [eose]);
        }, reply === 'silent' ? 20_000 : reply.delay);
        active.set(id, () => {
          clearTimeout(timer);
          // Native ownership ends when cancellation settles, not when the caller stops waiting.
          setTimeout(() => reject(new Error('cancelled')), 25);
        });
        peak = Math.max(peak, active.size);
      });
    },
    cancelPublishedRelay(id) {
      const cancel = active.get(id);
      if (cancel) {
        active.delete(id);
        cancel();
        cancelled++;
      }
    },
    revokeAllPublishedRelay() {},
  };
  let elapsedForRelays: number | undefined;
  const nativeLookup = createNativePublishedRelayLookup(port, undefined, {queue:createRelayReadQueue(),priority:'open'});
  const operation = resolvePublishedManifest(link, {
    source: {
      async query(...args) {
        try { return await nativeLookup.query(...args); }
        finally { elapsedForRelays = elapsed; }
      },
      readHtml: async () => { throw new Error('Manifest lookup must not read HTML'); },
    },
    lookupRelays: selected.slice(0, 16), ...(discovery ? { networkRelays: selected.slice(16) } : {}),
    signal: new AbortController().signal, assertActive() {},
  }).then<Result, Result>(value => ({ manifestId: value.id }), (error: { code: string }) => ({ code: error.code }));
  while (elapsedForRelays === undefined && elapsed < 10_000) {
    await new Promise<void>(resolve => setImmediate(resolve));
    if (elapsedForRelays !== undefined) break;
    tick(25);
    elapsed += 25;
  }
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(elapsedForRelays, elapsed, 'relay lookup must settle within ten seconds');
  const result = await operation;
  assert.ok(peak <= 4);
  assert.equal(active.size, 0);
  t.diagnostic(`${elapsed} ms, ${attempted.length} attempts, ${new Set(attempted).size} distinct peers, ${peak} peak, ${cancelled} cancellations, ${'code' in result ? result.code : 'found'}`);
  return { result, elapsed, attempted, cancelled };
}

for (const count of [4, 8, 16, 26]) {
  for (const delay of [2_100, 3_500]) {
    test(`${count} peers retain a sole ${delay} ms carrier while three free slots try other peers`, async t => {
      const observed = await lookup(t, relays.slice(0, count), index => index === 0 ? { delay, event: later } : { delay: 100 });
      assert.deepEqual(observed.result, { manifestId: later.id });
      assert.equal(observed.elapsed, delay);
      assert.deepEqual(observed.attempted, relays.slice(0, count));
      assert.equal(observed.cancelled, 0);
    });
  }
}

test('an unpinned Lookup-only open retains a slow authenticated response', async t => {
  const observed = await lookup(t, relays.slice(0, 16), index => index === 0 ? { delay: 3_500, event: later } : { delay: 100 }, false);
  assert.deepEqual(observed.result, { manifestId: later.id });
  assert.equal(observed.elapsed, 3_500);
  assert.equal(observed.attempted.length, 16);
});

for (const count of [4, 8, 16, 26]) {
  test(`configured prefix of ${count} peers with newer signed copies starting at peer nine`, async t => {
    const observed = await lookup(t, relays.slice(0, count), index => ({
      delay: index === 17 ? 3_500 : 100,
      event: index === 8 || index === 17 ? later : index === 0 ? earlier : undefined,
    }));
    assert.deepEqual(observed.result, { manifestId: count >= 9 ? later.id : earlier.id });
    assert.equal(observed.attempted.length, count);
  });
}

test('a cross-role late signed conflict prevents downloading either version', async t => {
  const observed = await lookup(t, relays, index => {
    if (index === 0) return { delay: 100, event: later };
    if (index === 25) return { delay: 3_500, event: conflict };
    return { delay: 100 };
  });
  assert.deepEqual(observed.result, { code: 'PUBLISHED_REVISION_CONFLICT' });
  assert.equal(observed.attempted.length, 26);
});

test('silent peers leave room for the last first-attempt peer before the overall deadline', async t => {
  const observed = await lookup(t, relays, index => index === 25 ? { delay: 100, event: later } : 'silent');
  assert.deepEqual(observed.result, { manifestId: later.id });
  assert.deepEqual(observed.attempted.slice(0, relays.length), relays);
  assert.equal(observed.attempted.filter(relay => relay === relays[25]).length, 1);
  assert.ok(observed.attempted.length <= relays.length + 4);
  assert.equal(observed.cancelled, observed.attempted.length - 1);
});

test('blocked and silent peers cannot turn an incomplete lookup into publication absence', async t => {
  const observed = await lookup(t, relays.slice(0, 8), index => index === 0 ? 'blocked' : index === 1 ? 'silent' : { delay: 100 });
  assert.deepEqual(observed.result, { code: 'PUBLISHED_LOOKUP_UNAVAILABLE' });
  assert.deepEqual(observed.attempted.slice(0, 8), relays.slice(0, 8));
  assert.equal(observed.elapsed, 10_000);
});

test('a completed empty set reports publication absence', async t => {
  const observed = await lookup(t, relays.slice(0, 8), () => ({ delay: 100 }));
  assert.deepEqual(observed.result, { code: 'PUBLISHED_NOT_FOUND' });
  assert.equal(observed.elapsed, 200);
});

test('eight authorised peers including the unique carrier improve coverage at the same request count', async t => {
  const selected = [...relays.slice(0, 7), relays[8]!];
  const observed = await lookup(t, selected, index => ({
    delay: 100, event: index === 8 ? later : index === 0 ? earlier : undefined,
  }));
  assert.deepEqual(observed.result, { manifestId: later.id });
  assert.deepEqual(observed.attempted, selected);
  assert.equal(observed.elapsed, 200);
});
