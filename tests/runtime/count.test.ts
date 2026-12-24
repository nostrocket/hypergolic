import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { countWire, CountRequestError, parseCountRequest, readCountReply } from '../../src/count/count-contract.ts';
import { createCountService } from '../../src/count/count-service.ts';

const first = {kinds:[1111],'#A':['30023:' + 'a'.repeat(64) + ':example']};
const other = {kinds:[1111],'#E':['b'.repeat(64)]};
const request = {type:'count.query',id:'c1',filters:[first,other]};
const trace = JSON.parse(readFileSync('tools/conformance/count/trace.json','utf8'));
test('relay count results agree with the Lean decision oracle for zero and positive results', () => {
  assert.equal(trace.length,12);
  for (const {allow,relay,result} of trace) assert.deepEqual(readCountReply(['COUNT','s',relay],'s',{approximate:allow,hll:false}),result);
});

test('one COUNT preserves OR filters, uppercase tags, and no artificial result limit', () => {
  const parsed = parseCountRequest(request);
  assert.deepEqual(parsed.options,{approximate:false,hll:false});
  assert.deepEqual(JSON.parse(countWire('s',parsed)),['COUNT','s',first,other]);
  for (const filters of [[],[{kinds:[]}],[{kinds:[1],'#A':[]}],[{search:'all'}]])
    assert.throws(() => parseCountRequest({...request,filters}),CountRequestError);
  for (const filters of [[{kinds:[4],authors:['a'.repeat(64)]}],[{kinds:[1]}],[{...first,limit:2}]])
    assert.throws(() => parseCountRequest({...request,filters}),CountRequestError);
  for (const options of [null,{hll:1},{approximate:'false'},{relays:['wss://other.test']},[]])
    assert.throws(() => parseCountRequest({...request,options}),CountRequestError);
});

test('correlates responses, strips payloads and projects HLL only on request', () => {
  assert.deepEqual(readCountReply([], 's', {approximate:false,hll:false}), {ok:false,error:'exact-count-unavailable'});
  const hll = '01'.repeat(256);
  const frame = ['COUNT','s',{count:9,approximate:false,hll,event:{content:'never returned'}}];
  assert.deepEqual(readCountReply(frame,'s',{approximate:false,hll:false}),{ok:true,count:9});
  assert.deepEqual(readCountReply(frame,'s',{approximate:false,hll:true}),{ok:true,count:9,hll});
  assert.deepEqual(readCountReply(['COUNT','s',{count:1,hll}],'s',{approximate:false,hll:true}),{ok:false,error:'exact-count-unavailable'});
  const capped = ['COUNT','s',{count:100,limited:true}];
  for (const approximate of [true,false]) {
    assert.deepEqual(readCountReply(capped,'s',{approximate,hll:false}),
      {ok:false,error:approximate ? 'count-unavailable' : 'exact-count-unavailable'});
  }
  for (const bad of [['COUNT','x',{count:0}],['EVENT','s',{}],['COUNT','s',{count:-1}],['COUNT','s',{count:1.2}],['COUNT','s',{count:0,approximate:'false'}]])
    assert.deepEqual(readCountReply(bad,'s',{approximate:true,hll:true}),{ok:false,error:'count-unavailable'});
  assert.deepEqual(readCountReply(['CLOSED','s','not supported'],'s',{approximate:false,hll:false}),{ok:false,error:'relay-refused'});
});

test('uses the first configured relay once and cancels on revocation',async () => {
  const controller = new AbortController();
  const calls: string[] = [];
  const operation='11111111-1111-4111-8111-111111111111';
  const port = {
    newInstanceId:()=>operation,
    async countRelay(_token:string,_id:string,url:string,wire:string,sub:string) {
      calls.push(url); assert.deepEqual(JSON.parse(wire),['COUNT',sub,first,other]);
      return [JSON.stringify(['COUNT',sub,{count:3,approximate:false}])];
    },
    cancelPublishedRelay(id:string) {calls.push(id);},
  };
  const relays=()=>['wss://nos.lol','wss://relay.ditto.pub'];
  const query = createCountService(port,relays);
  assert.deepEqual(await query('lease',parseCountRequest(request),controller.signal,()=>{}),{ok:true,count:3});
  assert.deepEqual(calls,['wss://nos.lol']);
  const cancelled = createCountService({...port,async countRelay(){controller.abort();return [];}},relays);
  assert.deepEqual(await cancelled('lease',parseCountRequest(request),controller.signal,()=>{}),{ok:false,error:'policy-denied'});
  assert.equal(calls.at(-1),operation);
});

import { createCapabilityBroker } from '../../src/runtime/capability-broker.ts';
import { publishedCapabilityCompatibility } from '../../src/napplets/first-open-consent.ts';
import { NativeLeases } from './native-leases.ts';
import { setup, hex } from '../storage/harness.ts';

test('Count-only consent, grant upgrades, request replay and revocation are enforced by the broker',async t => {
  const {database} = await setup(t);
  const native = new NativeLeases();
  const owner = {sessionId:'count',generation:'count-generation',epoch:0,user:hex(1),publisher:hex(2),
    appId:'count-app',version:hex(3),instanceId:'count',fixture:'published',domains:['count']};
  assert.deepEqual(publishedCapabilityCompatibility(['count'],[]).domains,['count']);
  assert.deepEqual(publishedCapabilityCompatibility(['count'],[],'before-count').domains,[]);
  let calls = 0;
  const service = {query:async()=>[],count:async()=>{calls++;return {ok:true as const,count:0};}};
  const broker = createCapabilityBroker(database,native,{registration:owner,assertActive(){}}, {queries: service});
  const first = native.add(owner,request);
  await broker.dispatch(first);
  assert.deepEqual(native.results.get(first),{type:'count.query.result',id:'c1',ok:true,count:0});
  const second = native.add(owner,request);
  await broker.dispatch(second);
  assert.deepEqual(native.results.get(second),{type:'count.query.result',id:'c1',ok:false,error:'policy-denied'});
  const malformed = native.add(owner,{...request,id:'bad',filters:[]});
  await broker.dispatch(malformed);
  assert.deepEqual(native.results.get(malformed),{type:'count.query.result',id:'bad',ok:false,error:'invalid-filter'});
  const denied = {...owner,domains:['relay']};
  const other = createCapabilityBroker(database,native,{registration:denied,assertActive(){}}, {queries: service});
  const token = native.add(denied,request);
  await other.dispatch(token);
  assert.equal(native.results.get(token),null);
  assert.equal(calls,1);
  let start!:()=>void;
  const started=new Promise<void>(resolve=>{start=resolve;});
  const pending=createCapabilityBroker(database,native,{registration:owner,assertActive(){}}, {queries: {...service,
    count:async(_token,_request,signal)=>{
      start();
      await new Promise<void>(resolve=>signal.addEventListener('abort',()=>resolve(),{once:true}));
      return {ok:true,count:5};
    }}});
  const late=native.add(owner,{...request,id:'late'});const work=pending.dispatch(late);
  await started;pending.revoke();await work;
  assert.equal(native.results.get(late),null);
});
