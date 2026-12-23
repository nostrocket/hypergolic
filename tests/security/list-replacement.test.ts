import assert from 'node:assert/strict';
import test from 'node:test';
import {finalizeEvent, getPublicKey} from 'nostr-tools/pure';
import {checkReplacement, compareLists, losesMuch, type CurrentListReader, type ListReplacement} from '../../src/lists/list-replacement.ts';
import {createCurrentListReader} from '../../src/lists/native-current-list.ts';
import type {NativePublishedRelayPort} from '../../src/napplets/native-published-relay.ts';
import {ApprovalService, type ApprovalOrigin, type NativeApprovalLeasePort} from '../../src/security/approval-service.ts';

const secret = new Uint8Array(32).fill(3), user = getPublicKey(secret);
const key = (index: number) => index.toString(16).padStart(64, '0');
const keys = (count: number) => Array.from({length: count}, (_, index) => key(index + 1));
const list = (kind: number, tags: string[][]) => finalizeEvent({kind, content: '', created_at: 1_700_000_000, tags}, secret);
const follows = (values: readonly string[]) => list(3, values.map(value => ['p', value]));
const compare = (before: ReturnType<typeof list>, after: ReturnType<typeof list>) => compareLists({event: before, partial: false}, after);

test('a comparison counts each account once and ignores tags that are not accounts', () => {
  const change = compare(follows([key(1), key(1), key(2)]), list(3, [['p', key(2)], ['p', 'nonsense'], ['e', key(9)], ['p', key(3)]]));
  assert.deepEqual([change.before, change.after, change.added, change.removed], [2, 2, [key(3)], [key(1)]]);
});
test('a relay comparison follows normalized addresses and reports changed roles', () => {
  const change = compare(list(10002, [['r', 'wss://one.example.org'], ['r', 'wss://two.example.org', 'read'], ['r', 'wss://three.example.org']]),
    list(10002, [['r', 'wss://one.example.org/', 'read'], ['r', 'wss://two.example.org', 'read'], ['r', 'wss://two.example.org', 'write']]));
  assert.deepEqual(change.removed, ['wss://three.example.org']);
  assert.deepEqual(change.changed, ['wss://one.example.org: read and write → read', 'wss://two.example.org: read → read and write']);
});
test('only a loss of ten entries, a quarter of the list or everything asks again', () => {
  for (const [before, after, expected] of [[1, 0, true], [4, 3, false], [9, 7, false], [8, 6, true], [100, 91, false], [100, 90, true], [0, 5, false], [5, 9, false]] as const) {
    assert.equal(losesMuch(compare(follows(keys(before)), follows(keys(after)))), expected, `${before} to ${after}`);
  }
});

const reader = (current: ReturnType<typeof list> | null | Error, profiles: CurrentListReader['profiles'] = async () => []): CurrentListReader => ({
  async read() { if (current instanceof Error) throw current; return {event: current, partial: false}; }, profiles});
const run = async (value: CurrentListReader | undefined, event = follows(keys(1))) => {
  const seen: ListReplacement[] = [];
  await checkReplacement(value, user, event, new AbortController().signal, () => {}, next => seen.push(next));
  return seen;
};
test('a failed or missing read is unavailable, never an empty list', async () => {
  for (const value of [undefined, reader(new Error('offline'))]) assert.deepEqual((await run(value)).map(row => row.status), ['checking', 'unavailable']);
});
test('names come from profiles, then from the list itself, and a failed lookup keeps the comparison', async () => {
  const current = list(3, [['p', key(1)], ['p', key(2), '', 'Bea'], ['p', user, '', 'Old name']]);
  const profile = finalizeEvent({kind: 0, content: JSON.stringify({display_name: 'Ada'}), created_at: 1, tags: []}, secret);
  const named = (await run(reader(current, async () => [profile]))).at(-1)!;
  assert.ok(named.status === 'compared'); assert.deepEqual({...named.names}, {[key(2)]: 'Bea', [user]: 'Ada'});
  const kept = (await run(reader(current, async () => { throw new Error('offline'); }))).at(-1)!;
  assert.ok(kept.status === 'compared'); assert.equal(kept.names[key(2)], 'Bea');
});
test('other event kinds are not compared', async () => assert.deepEqual(await run(reader(null), list(1, [])), []));

const origin: ApprovalOrigin = {sessionId: 'one', generation: 'one', epoch: 1, user, publisher: 'b'.repeat(64), appId: 'app', version: 'c'.repeat(64), instanceId: 'one'};
function service(currentLists: CurrentListReader | undefined, event = follows(keys(1))) {
  let approved = false, live = true, signed = 0;
  const port: NativeApprovalLeasePort = {
    take: () => ({lease: {}, origin, requestId: 'wire', event: {kind: event.kind, content: '', tags: event.tags, created_at: event.created_at}}),
    isLive: () => live, mayReview: () => live && !approved, approveOnce: () => approved = true, isApproved: () => live && approved,
    cancel() { live = false; }, dismiss() { live = false; }, resume() {}, finish() { live = false; },
  };
  const value = new ApprovalService(port, {assertActive() {}}, {currentLists, async sign() { signed++; return JSON.parse(JSON.stringify(event)); },
    publishEvent: async (sent, relays) => relays.map(relay => ({relay, eventId: sent.id, status: 'accepted' as const, reason: ''}))});
  value.focus('one'); value.enqueue('token', ['wss://relay.example.org']);
  return {value, signed: () => signed, id: value.getSnapshot().current!.id};
}
const settle = () => new Promise(resolve => setImmediate(resolve));

test('the queue refuses to sign before the comparison, then requires the matching confirmation', async () => {
  let answer!: (value: Awaited<ReturnType<CurrentListReader['read']>>) => void;
  const h = service({read: () => new Promise(resolve => { answer = resolve; }), profiles: async () => []});
  await assert.rejects(h.value.approve(h.id, {confirmedListId: h.id}));
  answer({event: follows(keys(30)), partial: false}); await settle();
  await assert.rejects(h.value.approve(h.id));
  await assert.rejects(h.value.approve(h.id, {confirmedListId: 'another'}));
  assert.equal(h.signed(), 0);
  await h.value.approve(h.id, {confirmedListId: h.id}); assert.equal(h.signed(), 1);
});
test('an unavailable list needs confirmation and is read again when the app returns', async () => {
  let online = false;
  const h = service({async read() { if (!online) throw new Error('offline'); return {event: follows(keys(1)), partial: false}; }, profiles: async () => []});
  await settle(); await assert.rejects(h.value.approve(h.id));
  online = true; h.value.background(); h.value.foreground(); h.value.resume(); await settle();
  assert.equal(h.value.getSnapshot().current?.replacement?.status, 'compared');
  await h.value.approve(h.id); assert.equal(h.signed(), 1);
});
test('declining stops the list read', async () => {
  let stopped: AbortSignal | undefined;
  const h = service({read: (_kind, _user, signal) => { stopped = signal; return new Promise(() => {}); }, profiles: async () => []});
  h.value.reject(h.id); assert.equal(stopped?.aborted, true); assert.equal(h.value.getSnapshot().current, null);
});

test('the reader asks the user\'s own and configured relays, and never mistakes silence for an empty list', async () => {
  const asked = new Set<string>(), current = follows(keys(2));
  let sequence = 0, answers: Record<string, 'list' | 'empty' | 'down'> = {};
  const native = {
    newInstanceId: () => `00000000-0000-4000-8000-${String(++sequence).padStart(12, '0')}`, cancelPublishedRelay() {},
    async queryPublishedRelay(_operation: string, url: string, _request: string, subscription: string) {
      asked.add(url);
      const answer = answers[url] ?? 'empty';
      if (answer === 'down') throw Object.assign(new Error('down'), {code: 'ERR_RELAY_TRANSPORT'});
      return [...(answer === 'list' ? [JSON.stringify(['EVENT', subscription, current])] : []), JSON.stringify(['EOSE', subscription])];
    },
  } as unknown as NativePublishedRelayPort;
  const [own, network, lookup] = ['wss://own.example.org', 'wss://network.example.org', 'wss://lookup.example.org'];
  const resolver = {resolve: async () => ({source: 'nip65' as const, incomplete: false, list: {event: current, read: [], write: [own!], deniedDestinations: 0}})};
  const reader = createCurrentListReader(native, resolver as never, () => ({networkRelays: [network!], lookupRelays: [lookup!, network!]}));
  const read = () => reader.read(3, user, new AbortController().signal, () => {});
  answers = {[own!]: 'list'};
  assert.deepEqual(await read().then(result => [result.event?.id, result.partial]), [current.id, false]);
  assert.deepEqual([...asked].sort(), [own, network, lookup].sort());
  answers = {[own!]: 'list', [network!]: 'down'}; assert.equal((await read()).partial, true);
  answers = {}; assert.deepEqual(await read(), {event: null, partial: false});
  answers = {[own!]: 'down'}; await assert.rejects(read());
});
