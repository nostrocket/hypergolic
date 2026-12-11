import assert from 'node:assert/strict';
import test from 'node:test';
import {createCapabilityBroker} from '../../src/runtime/capability-broker.ts';
import {decodeNativeRegistration, type NativeRegistration} from '../../src/runtime/capability-protocol.ts';
import {REVIEWED_DATA_ACCESS} from '../../src/runtime/reviewed-data-access.ts';
import type {DurableDelivery} from '../../src/outbox/durable-delivery.ts';
import {hex, setup} from '../storage/harness.ts';
import {NativeLeases} from './native-leases.ts';

const base: NativeRegistration = {sessionId:'data-guest',generation:'generation',epoch:1,user:hex(1),publisher:hex(2),
  appId:'data-test',version:hex(3),instanceId:'instance',fixture:'published',domains:['outbox','relay']};

test('the reviewed data profile is accepted only for published registrations with a matching domain', () => {
  const reviewed = {...base,dataAccessProfile:REVIEWED_DATA_ACCESS};
  assert.equal(decodeNativeRegistration(reviewed).dataAccessProfile,REVIEWED_DATA_ACCESS);
  assert.throws(() => decodeNativeRegistration({...reviewed,fixture:'feed-lab'}));
  assert.throws(() => decodeNativeRegistration({...reviewed,domains:['theme']}));
  assert.throws(() => decodeNativeRegistration({...reviewed,dataAccessProfile:'other'}));
});

test('encrypted publication preparation and durable status reach their owners only after grant renewal', async t => {
  const {database} = await setup(t);
  const native = new NativeLeases();
  const calls: string[] = [];
  const direct = {async prepare() {calls.push('prepare'); throw Error('selected signer cannot encrypt');},
    bind() {return null;}, revoke() {}};
  const delivery = {async control() {calls.push('status'); return {state:'pending'};}} as unknown as DurableDelivery;
  for (const renewed of [false,true]) {
    const registration: NativeRegistration = {...base,...(renewed ? {dataAccessProfile:REVIEWED_DATA_ACCESS} : {})};
    const broker = createCapabilityBroker(database,native,{registration,direct,assertActive() {}},undefined,undefined,
      undefined,undefined,undefined,undefined,undefined,undefined,delivery);
    const id = 'encrypted-event';
    const encrypted = native.add(registration,{type:'relay.prepareDirect',id,request:{type:'relay.publishEncrypted',id,
      recipient:hex(3),event:{kind:4,created_at:1791158400,tags:[],content:'Scoped test'}}});
    const durable = native.add(registration,{type:'outbox.deliveryStatus',id:'delivery-status',deliveryId:'durable-test-id-0001'});
    await broker.dispatch(encrypted);
    await broker.dispatch(durable);
    assert.deepEqual(native.results.get(encrypted),{type:'relay.prepareDirect.result',id,
      error:renewed ? 'selected signer cannot encrypt' : 'encrypted publication unavailable'});
    assert.deepEqual(native.results.get(durable),{type:'outbox.deliveryStatus.result',id:'delivery-status',
      ...(renewed ? {result:{state:'pending'}} : {error:'delivery unavailable'})});
    assert.deepEqual(calls,renewed ? ['prepare','status'] : []);
    broker.revoke();
  }
});
