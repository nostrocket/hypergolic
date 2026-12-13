import assert from 'node:assert/strict';
import test from 'node:test';
import {createCapabilityBroker} from '../../src/runtime/capability-broker.ts';
import type {NativeRegistration} from '../../src/runtime/capability-protocol.ts';
import {LIMITS} from '../../src/storage/ports.ts';
import {setup, registration, hex} from '../storage/harness.ts';
import {NativeLeases} from './native-leases.ts';

function caller(domains: string[]): NativeRegistration {
  const {assertActive: _check, ...scope} = registration();
  return {...scope, domains, fixture: 'published', epoch: 1, sessionId: 'current', generation: 'v1'};
}

test('all eight System accessors return correlated, scoped snapshots through the capability broker', async t => {
  const {database, sqlite} = await setup(t);
  const owner = caller(['system', 'storage']), leases = new NativeLeases();
  const broker = createCapabilityBroker(database, leases, {registration: owner, assertActive() {}});
  const foreign = database.bindStorage({...owner, user: hex(4), assertActive() {}});
  await foreign.port.set('private-foreign-key', 'private-other-value'.repeat(500));
  foreign.revoke();
  let serial = 0;
  const invoke = async (type: string, fields: object = {}) => {
    const id = String(++serial);
    const token = leases.add(owner, {type, id, ...fields});
    await broker.dispatch(token);
    const result = leases.results.get(token) as Record<string, unknown>;
    assert.equal(result.type, type + '.result');
    assert.equal(result.id, id);
    return Object.fromEntries(Object.entries(result).filter(([key]) => key !== 'id' && key !== 'type'));
  };
  assert.deepEqual(await invoke('system.naps'), {naps: ['shell', 'storage', 'system'].map(domain => ({domain, supported: true}))});
  assert.deepEqual(await invoke('system.services'), {services: [{name:'capability-broker', available:true, health:'ok'}]});
  assert.deepEqual(await invoke('system.relays'), {relays: [], error:'unavailable'});
  assert.deepEqual(await invoke('system.eventCache'), {status:{available:false, health:'unknown'}, error:'unavailable'});
  assert.deepEqual(await invoke('system.media'), {status:{available:false, health:'unavailable'}});
  const first = sqlite.calls.length;
  const storage = {available:true, health:'ok', bytesQuota:LIMITS.namespaceBytes, bytesUsed:0, persistent:true};
  assert.deepEqual(await invoke('system.nappletStorage'), {status:storage});
  assert.deepEqual(await invoke('system.scope', {name:'storage'}), {
    scope:{name:'storage',available:true,health:'ok',details:{bytesQuota:LIMITS.namespaceBytes,bytesUsed:0,persistent:true}}});
  assert(sqlite.calls.slice(first).every(({sql}) => sql.startsWith('SELECT count(*)')));
  await invoke('storage.set', {key:'sample',value:'example'});
  assert.deepEqual(await invoke('system.nappletStorage'), {status:{...storage, bytesUsed:4096}});
  assert.deepEqual(await invoke('system.scopes'), {scopes:[
    {name:'storage',available:true,health:'unknown'}, {name:'media',available:false,health:'unavailable'}]});
  assert.deepEqual(await invoke('system.scope', {name:'private-foreign-key'}), {error:'unknown scope'});
  assert.deepEqual(await invoke('system.scope', {name:'storage', user:hex(4)}), {error:'unknown scope'});
});

test('System requires the current native grant and drops a read revoked while measuring', async t => {
  const {database, sqlite} = await setup(t);
  const leases = new NativeLeases();
  const without = caller(['storage']);
  const denied = createCapabilityBroker(database, leases, {registration:without, assertActive() {}});
  const token = leases.add(without, {type:'system.naps', id:'denied'});
  await denied.dispatch(token);
  assert.deepEqual(leases.results.get(token), {type:'system.naps.result', id:'denied', error:'policy denied'});
  const accepted = caller(['storage','system']);
  const broker = createCapabilityBroker(database, leases, {registration:accepted, assertActive() {}});
  const active = leases.add(accepted, {type:'system.nappletStorage', id:'revoked'});
  sqlite.onStep = sql => {if (sql.startsWith('SELECT count(*)')) broker.revoke();};
  await broker.dispatch(active);
  assert.equal(leases.results.get(active), null);
});

test('System probes count this endpoint and expose profile cache usage only after its successful read',async t => {
  const {database} = await setup(t);
  const config = caller(['system','media','identity','relay']);
  const leases = Object.assign(new NativeLeases(),{async getMediaSessionCount(sessionId:string,generation:string) {
    assert.equal(sessionId,config.sessionId); assert.equal(generation,config.generation); return 1 as const;
  }});
  const relay = {url:'wss://test.example',read:true,write:false,connected:true,health:'ok'};
  let measured = 0;
  const identity = {publicKey:() => config.user,
    async read(req:{type:string;id:string}) { return {type:req.type + '.result',id:req.id,profile:{name:'Test'}}; },
    async profileCacheUsage(reg:NativeRegistration,active:() => void) { active(); assert.equal(reg.user,config.user); measured++; return 4096; }};
  const broker = createCapabilityBroker(database,leases,{registration:config,assertActive(){},relayStatus:() => [relay]},undefined,undefined,undefined,identity);
  t.after(() => broker.revoke());
  let i = 0;
  async function invoke(type:string, fields:object={}) {
    const token = leases.add(config,{type,id:String(++i),...fields}); await broker.dispatch(token);
    return leases.results.get(token) as Record<string,unknown>;
  }
  assert.deepEqual((await invoke('system.media')).status,{available:true,health:'ok',activeSessions:1});
  assert.deepEqual((await invoke('system.scope',{name:'media'})).scope,{name:'media',available:true,health:'ok',details:{activeSessions:1}});
  assert.deepEqual((await invoke('system.relays')).relays,[relay]);
  assert.equal((await invoke('system.eventCache')).error,'unavailable'); assert.equal(measured,0);
  await invoke('identity.getProfile');
  assert.deepEqual((await invoke('system.eventCache')).status,{available:true,health:'ok',persistent:true,bytesUsed:4096});
  assert.equal(measured,1);
});
