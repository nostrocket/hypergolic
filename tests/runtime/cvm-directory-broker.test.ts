import assert from 'node:assert/strict';
import test from 'node:test';
import {finalizeEvent} from 'nostr-tools/pure';
import {commonToolHash} from '../../src/cvm/cvm-directory-schema.ts';
import type {CvmProfile} from '../../src/cvm/cvm-profile.ts';
import type {RelayQueryService} from '../../src/network/native-relay-query.ts';
import {createCapabilityBroker} from '../../src/runtime/capability-broker.ts';
import type {NativeRegistration} from '../../src/runtime/capability-protocol.ts';
import type {ShellDatabase} from '../../src/storage/database.ts';
import {NativeLeases} from './native-leases.ts';

const inputSchema = {type: 'object'};
const schemaHash = commonToolHash('lookup', inputSchema);
const published = {
  sessionId: 'session', generation: 'generation', epoch: 5, user: '1'.repeat(64), publisher: '2'.repeat(64),
  appId: 'cvm-tests', version: '3'.repeat(64), instanceId: 'session', fixture: 'published', domains: ['cvm'],
};
const event = finalizeEvent({kind: 11317, created_at: 10, tags: [], content: JSON.stringify({tools: [{
  name: 'lookup', inputSchema, _meta: {'io.contextvm/common-schema': {schemaHash}},
}]})}, new Uint8Array(32).fill(7));

function setup(profile: CvmProfile, queries: RelayQueryService) {
  const native = new NativeLeases();
  const registration: NativeRegistration = {...published, cvmProfile: profile};
  const owner = {registration, assertActive() {}};
  const broker = createCapabilityBroker({} as ShellDatabase, native, owner, {queries});
  const add = (operation: object, id: string, bound = registration) => native.add(bound, {
    type: 'cvm.directory', id, operation: {...operation, id}, timeoutMs: 1000,
  });
  return {native, registration, broker, add};
}

test('the trusted broker reads public directory metadata only for the exact reviewed registration', async () => {
  let calls = 0;
  const queries: RelayQueryService = {
    async query(filters, signal, active, publicOnly) {
      calls++;
      assert.equal(signal.aborted, false);
      active();
      assert.equal(publicOnly, true);
      assert.deepEqual(filters[0].kinds, [11317]);
      return [{event}];
    },
  };
  const {native, registration, broker, add} = setup('directory-free-v2', queries);
  const has = {type:'cvm.registry.has', selector: {schemaHash}};
  const invalid = [
    add(has, 'foreign', {...registration,generation:'different'}),
    add({type:'cvm.registry.call', selector:{schemaHash}, tool:'lookup', args:{query:'private'}}, 'execute'),
    add({...has, args:{query:'private'}}, 'extra'),
    native.add(registration, {type:'cvm.directory', id:'outer', operation:{...has,id:'different'}, timeoutMs:1000}),
  ];
  for (const token of invalid) {
    await broker.dispatch(token);
    assert.equal(native.results.get(token), null);
  }
  assert.equal(calls, 0);
  const current = add(has, 'valid');
  await broker.dispatch(current);
  assert.deepEqual(native.results.get(current), {
    type:'cvm.directory.result', id:'valid',
    response:{type:'cvm.registry.has.result', id:'valid', providers:[{pubkey:event.pubkey}]},
  });
  assert.equal(calls, 1);
  const replay = add(has, 'valid');
  await broker.dispatch(replay);
  assert.equal(native.results.get(replay), null);
  assert.equal(calls, 1);

  const old = setup('free-foreground-v1', queries);
  const legacy = old.add(has, 'old-direct-grant');
  await old.broker.dispatch(legacy);
  assert.equal(old.native.results.get(legacy), null);
  assert.equal(calls, 1);
});

test('revoking the native lease aborts directory relay reads and suppresses delivery', async () => {
  const {promise: entered, resolve: start} = Promise.withResolvers<void>();
  const queries: RelayQueryService = {
    query(_filters, signal) {
      start();
      return new Promise((_, reject) => signal.addEventListener('abort', () => reject(Error('revoked')), {once:true}));
    },
  };
  const {native, broker, add} = setup('directory-free-v2', queries);
  const token = add({type:'cvm.discover'}, 'revoked');
  const result = broker.dispatch(token);
  await entered;
  native.revoke(token);
  await result;
  assert.equal(native.results.get(token), null);
});
