import test from 'node:test';
import assert from 'node:assert/strict';
import { createCapabilityBroker } from '../../src/runtime/capability-broker.ts';
import type { NativeRegistration } from '../../src/runtime/capability-protocol.ts';
import { identityResult } from '../../src/runtime/capability-protocol.ts';
import { createNappletDiagnostics } from '../../src/runtime/napplet-diagnostics.ts';
import { NativeLeases } from './native-leases.ts';
import { setup, hex } from '../storage/harness.ts';
const registration = (patch: Partial<NativeRegistration> = {}): NativeRegistration => ({ sessionId: 'feed-lab-1', generation: 'generation-1', epoch: 0,
  user: hex(1), publisher: hex(2), appId: 'feed-lab', version: hex(3), instanceId: 'feed-lab-1', fixture: 'feed-lab', domains: ['relay'], ...patch });
const request = (id = 'query') => ({ type: 'relay.query', id, filters: [{ kinds: [1] }] });
test('bundled and published catalogs read recommendation metadata through ordinary Relay', async t => {
  const {database} = await setup(t);
  const native = new NativeLeases();
  const filters = [{kinds: [30267], '#d': ['napplets'], limit: 32}];
  for (const fixture of ['napplet-discovery', 'published'] as const) {
    const owner = registration({fixture});
    const broker = createCapabilityBroker(database, native, {registration: owner, assertActive() {}}, {queries: {
      async query(received) {assert.deepEqual(received, filters); return [];},
      async queryDetailed() {throw Error('Unexpected query mode');},
    }});
    const token = native.add(owner, {type: 'relay.query', id: 'read', filters});
    await broker.dispatch(token);
    assert.deepEqual(native.results.get(token), {type: 'relay.query.result', id: 'read', events: []});
  }
});
test('query broker preserves native correlation and canonical empty/error semantics without SQL', async t => {
  const { database, sqlite } = await setup(t), native = new NativeLeases(), owner = registration();
  let fail = false, calls = 0;
  const broker = createCapabilityBroker(database, native, { registration: owner, assertActive() {} }, {queries: { query: async () => { calls++; if (fail) throw new Error('offline'); return []; } }});
  const before = sqlite.calls.length;
  const first = native.add(owner, request()); await broker.dispatch(first);
  assert.deepEqual(native.results.get(first), { type: 'relay.query.result', id: 'query', events: [] });
  fail = true;
  const second = native.add(owner, request('failure')); await broker.dispatch(second);
  assert.deepEqual(native.results.get(second), { type: 'relay.query.result', id: 'failure', error: 'relay query failed' });
  assert.equal(sqlite.calls.length, before); assert.equal(calls, 2);
});
test('opt-in query diagnostics report elapsed time without retaining filters, identifiers or errors', async t => {
  const {database} = await setup(t), native = new NativeLeases(), owner = registration();
  let now = 100, offline = false;
  const diagnostics = createNappletDiagnostics(() => now);
  const broker = createCapabilityBroker(database, native, {registration: owner, diagnostics, assertActive() {}}, {queries: {
    async query() {
      assert.equal(diagnostics.snapshot().at(-1)?.title, 'Relay query pending');
      now += 625;
      if (offline) throw new Error('private transport detail');
      return [];
    },
  }});
  for (const id of ['private-first', 'private-second']) {
    const token = native.add(owner, {...request(id), filters:[{authors:[hex(4)], limit:1}]});
    await broker.dispatch(token);
    offline = true;
  }
  assert.deepEqual(diagnostics.snapshot().slice(1), [
    {id:2, elapsed:0, title:'Relay query completed', detail:'Elapsed 625 ms.'},
    {id:3, elapsed:625, title:'Relay query failed', detail:'Elapsed 625 ms.'},
  ]);
});

test('missing grant, foreign generation and invalid filters cannot dispatch a read', async t => {
  const { database } = await setup(t), native = new NativeLeases(); let calls = 0;
  for (const [owner, captured, wire] of [
    [registration({ domains: ['identity'] }), registration({ domains: ['identity'] }), request()],
    [registration(), registration({ generation: 'foreign' }), request()],
    [registration(), registration(), { ...request(), filters: [{ authors: ['partial'] }] }],
    [registration(), registration(), { ...request(), user: hex(4) }],
  ] as const) {
    const broker = createCapabilityBroker(database, native, { registration: owner, assertActive() {} }, {queries: { query: async () => { calls++; return []; } }});
    const token = native.add(captured, wire); await broker.dispatch(token);
    const result = native.results.get(token);
    assert.ok(result === null || (result as { error?: string }).error === 'invalid relay query');
  }
  assert.equal(calls, 0);
});
test('correlation reuse cannot cause a second read', async t => {
  const { database } = await setup(t), native = new NativeLeases(), owner = registration(); let calls = 0;
  const broker = createCapabilityBroker(database, native, { registration: owner, assertActive() {} }, {queries: { query: async () => { calls++; return []; } }});
  const first = native.add(owner, request()), second = native.add(owner, { ...request(), filters: [{}] });
  await broker.dispatch(first); await broker.dispatch(second); assert.equal(calls, 1);
  assert.equal((native.results.get(second) as { error: string }).error, 'request already used or session limit reached');
});
for (const reason of ['broker', 'native', 'identity']) test(`in-flight ${reason} revocation aborts service and prevents stale delivery`, async t => {
  const { database } = await setup(t), native = new NativeLeases(), owner = registration(); let active = true, aborted = false;
  const broker = createCapabilityBroker(database, native, { registration: owner, assertActive() { if (!active) throw new Error('identity changed'); } }, {queries: { query: async (_, signal) => new Promise((resolve) => signal.addEventListener('abort', () => { aborted = true; resolve([]); }, { once: true })) }});
  const token = native.add(owner, request()), dispatch = broker.dispatch(token);
  if (reason === 'broker') broker.revoke(); else if (reason === 'native') native.revoke(token); else active = false;
  await dispatch; assert.equal(aborted, true); assert.equal(native.results.get(token), null);
});

test('public startup reads wait behind two active reads while a protected request still fails promptly', async t => {
  const {database} = await setup(t), native = new NativeLeases(), owner = registration({domains: ['identity','relay']});
  const started: string[] = [], release: Array<() => void> = [];
  const hold = (name: string) => new Promise<void>(resolve => {started.push(name); release.push(resolve);});
  const broker = createCapabilityBroker(database, native, {registration: owner, assertActive() {}}, {queries: {
    async query() {await hold('relay.query'); return [];},
  }, identityData: {
    async read(wire) {await hold(wire.type); return identityResult(wire, owner.user);},
  }});
  const token = (type: string) => native.add(owner, {type, id: type});
  const profile = broker.dispatch(token('identity.getProfile')), relays = broker.dispatch(token('identity.getRelays'));
  const followsToken = token('identity.getFollows'), follows = broker.dispatch(followsToken);
  const queryToken = native.add(owner, request()), query = broker.dispatch(queryToken);
  const protectedToken = token('identity.getMutes');
  await broker.dispatch(protectedToken);
  assert.equal((native.results.get(protectedToken) as {error: string}).error, 'identity data busy');
  assert.deepEqual(started, ['identity.getProfile','identity.getRelays']);
  release[0]!(); await profile;
  assert.deepEqual(started, ['identity.getProfile','identity.getRelays','identity.getFollows']);
  release[1]!(); await relays;
  assert.deepEqual(started, ['identity.getProfile','identity.getRelays','identity.getFollows','relay.query']);
  release[2]!(); release[3]!();
  await Promise.all([follows,query]);
  assert.deepEqual(native.results.get(followsToken), {type:'identity.getFollows.result',id:'identity.getFollows',pubkeys:[]});
  assert.deepEqual(native.results.get(queryToken), {type:'relay.query.result',id:'query',events:[]});
});

test('a queued public read whose original native lease expires never starts', async t => {
  const {database} = await setup(t), native = new NativeLeases(), owner = registration();
  const release: Array<() => void> = [];
  const broker = createCapabilityBroker(database, native, {registration:owner, assertActive() {}}, {queries: {
    async query() {await new Promise<void>(resolve => release.push(resolve)); return [];},
  }});
  const first = broker.dispatch(native.add(owner, request('first')));
  const second = broker.dispatch(native.add(owner, request('second')));
  const revoked = native.add(owner, request('revoked'));
  const waiting = broker.dispatch(revoked);
  native.revoke(revoked);
  release[0]!(); release[1]!();
  await Promise.all([first, second, waiting]);
  assert.equal(release.length, 2);
  assert.equal(native.results.get(revoked), null);
});
