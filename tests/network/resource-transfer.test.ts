import {loadTrace, sends} from '../reference-shell/trace.mts';
import type {ResourceResolvers} from '../../src/resources/resource-service.ts';
import {glyphFile,glyphStack,glyph,tile} from './resource-pbf-fixtures.ts';
import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { createResourceTransfers } from '../../src/resources/resource-transfers.ts';
import { createResourceBroker } from '../../src/resources/resource-broker.ts';
import { createResourceService } from '../../src/resources/resource-service.ts';
import { createResourceAdapter } from '../../runtime/src/resource-adapter.ts';
import { RESOURCE_LIMITS } from '../../src/resources/resource-contract.ts';
import type { NativeRegistration } from '../../src/runtime/capability-protocol.ts';
import {createNappletDiagnostics, redactedSummary} from '../../src/runtime/napplet-diagnostics.ts';

const registration: NativeRegistration = {sessionId:'resource-lab-1',generation:'generation-1',epoch:0,user:'1'.repeat(64),publisher:'2'.repeat(64),appId:'resource-lab',version:'3'.repeat(64),instanceId:'resource-lab-1',fixture:'resource-lab',domains:['resource','theme']};
const authority = {nativeToken:randomUUID(),assertActive() {}};
function harness(body = new TextEncoder().encode('a'.repeat(3 * 1024 * 1024)), fetch?: ResourceResolvers['https']) {
  let current = true;
  const active = () => { if (!current) throw Error('revoked'); };
  const transfers = createResourceTransfers(randomUUID);
  const service = createResourceService({ https:fetch ?? (async () => body), servers:() => [], sha256:async () => '' });
  const broker = createResourceBroker({service,transfers}, {registration,assertActive:active});
  const requests: unknown[] = [];
  const native = { async request(message: {type:string}) {
    requests.push(message);
    const result = await broker.dispatch(message,{...authority,assertActive:active});
    if (result === null) throw Error('denied');
    return JSON.parse(result);
  } };
  const adapter = createResourceAdapter(native, () => () => current);
  return {broker, adapter, requests, revoke:() => {current=false;broker.revoke();}, finish:()=>broker.revoke()};
}
test('single and mixed bulk resource failures retain safe codes and omit source URLs', async t => {
  const diagnostics = createNappletDiagnostics(() => 0);
  const service = createResourceService({https: async () => { throw Error('private transport failure'); }, servers: () => [], sha256: async () => ''});
  const broker = createResourceBroker({service, transfers: createResourceTransfers(randomUUID)}, {registration, diagnostics, assertActive() {}});
  t.after(() => broker.revoke());
  await broker.dispatch({type: 'resource.bytes', id: 'private-id', url: 'nhash1private'}, authority);
  await broker.dispatch({type: 'resource.bytesMany', id: 'private-batch', urls: [
    'data:text/plain,hello', 'https://example.org/private-source', 'unknown:private-scheme',
  ]}, authority);
  assert.deepEqual(diagnostics.snapshot().slice(1).map(row => row.detail), [
    'Elapsed 0 ms.\ndecode-failed', 'Elapsed 0 ms.\nnetwork-error\nunsupported-scheme',
  ]);
  assert.doesNotMatch(redactedSummary(diagnostics.snapshot()), /private|example.org|hello/);
});

test('private carrier delivers 3 MiB as canonical wire bytes while every native reply stays below the 2 MiB gate',async () => {
  const h = harness();
  try {
    const replies: Readonly<Record<string,unknown>>[]=[];
    await h.adapter({message:{type:'resource.bytes',id:'large',url:'https://assets.public.org/image'},send:reply=>{replies.push(reply);}});
    assert.equal(replies.length,1); const reply=replies[0]!;
    assert.deepEqual(Object.keys(reply).sort(),['blob','id','mime','type']);
    assert.equal(reply.mime,'text/plain');
    assert.equal(reply.blob, Buffer.from('a'.repeat(3*1024*1024)).toString('base64'));
    assert.equal(h.requests.length,13);
    for(const request of h.requests) assert.ok(JSON.stringify(request).length < 2 * 1024 * 1024);
    const last=h.requests.at(-1) as {handle:string;offset:number};
    assert.equal(await h.broker.dispatch({type:'resource.__chunk',id:'replay',handle:last.handle,offset:0},authority),null);
  } finally {h.finish();}
});
test('bulk adapter preserves exact order, canonical per-item errors and complete encoded bytes',async()=>{
  const h=harness(new TextEncoder().encode('hello'));const replies:Readonly<Record<string,unknown>>[]=[];
  try {
    await h.adapter({message:{type:'resource.bytesMany',id:'many',urls:['https://assets.public.org/a','htree:unsupported','data:,world']},send:reply=>{replies.push(reply);}});
    const items=replies[0]!.items as {url:string;ok:boolean;blob:string;mime:string;error?:string}[];
    assert.equal(items.length,3);
    assert.equal(items[0]!.blob,'aGVsbG8=');
    assert.equal(items[1]!.error,'unsupported-scheme');
    assert.equal(items[2]!.blob,'d29ybGQ=');
    for (const item of items.filter(item=>item.ok)) assert.equal(item.mime,'text/plain');
    assert.equal(items.some(item=>'transfer' in item),false);
  } finally {h.finish();}
});
test('modern resource requests do not grant a missing resource capability', async () => {
  const service = createResourceService({
    https: async () => assert.fail('A request without the resource grant reached HTTPS'),
    servers: () => ['https://assets.public.org'],
    sha256: async () => '',
  });
  const broker = createResourceBroker({service, transfers: createResourceTransfers(randomUUID)},
    {registration: {...registration, domains: ['theme']}, assertActive() {}});
  try {
    assert.equal(await broker.dispatch({type: 'resource.bytes', id: 'single',
      url: `blossom:${'a'.repeat(64)}.png`, servers: ['https://assets.public.org']}, authority), null);
    assert.equal(await broker.dispatch({type: 'resource.bytesMany', id: 'batch',
      requests: [{url: 'https://assets.public.org/image.png'}]}, authority), null);
  } finally { broker.revoke(); }
});
test('private handles cannot cross realms, skip a cursor or survive root cancel',()=>{
  const pool=createResourceTransfers(randomUUID); const a=pool.bind(()=>{}),b=pool.bind(()=>{});
  try {
    const value=a.stage('root',{bytes:new Uint8Array(RESOURCE_LIMITS.chunkBytes+1).fill(65),mime:'text/plain'});
    const request={type:'resource.__chunk',id:'chunk',handle:value.handle,offset:0};
    assert.throws(()=>b.read(request));assert.throws(()=>a.read({...request,offset:1}));
    assert.ok(a.read(request).base64);assert.throws(()=>a.read(request));a.cancel('root');
    assert.throws(()=>a.read({...request,offset:RESOURCE_LIMITS.chunkBytes}));
  } finally {a.revoke();b.revoke();}
});
test('revocation and expiry clear staged buffers without relying on an SDK read',()=>{
  let clock=0;let current=true;const pool=createResourceTransfers(randomUUID,()=>clock);
  const realm=pool.bind(()=>{if(!current)throw Error('revoked');});
  const value=realm.stage('root',{bytes:new Uint8Array([65]),mime:'text/plain'});
  clock=15000;assert.throws(()=>realm.read({type:'resource.__chunk',id:'read',handle:value.handle,offset:0}));
  const fresh=realm.stage('next',{bytes:new Uint8Array([65]),mime:'text/plain'});current=false;
  assert.throws(()=>realm.read({type:'resource.__chunk',id:'read',handle:fresh.handle,offset:0}));realm.revoke();
});
test('forged public scope/private metadata fails canonically and cancel emits no SDK acknowledgment',async()=>{
  const h=harness();const replies:Readonly<Record<string,unknown>>[]=[];
  try {
    await h.adapter({message:{type:'resource.bytes',id:'forged',url:'https://assets.public.org/a',transfer:{handle:randomUUID()},scope:'other'},send:reply=>{replies.push(reply);}});
    assert.deepEqual(replies,[{type:'resource.bytes.error',id:'forged',error:'invalid-request'}]);assert.equal(h.requests.length,0);
    await h.adapter({message:{type:'resource.cancel',id:'forged'},send:()=>{assert.fail('cancel must not reply');}});assert.equal(replies.length,1);
  } finally {h.finish();}
});
test('adapter rejects tampered chunks without forwarding a partial Blob',async()=>{
  const replies:Readonly<Record<string,unknown>>[]=[];
  const native={async request(request:{type:string;id?:unknown}) {
    if(request.type==='resource.bytes')return {type:request.type+'.result',id:request.id,transfer:{handle:randomUUID(),length:5,mime:'text/plain'}};
    return {type:request.type+'.result',id:request.id,base64:'QQ=='};
  }};
  await createResourceAdapter(native,()=>()=>true)({message:{type:'resource.bytes',id:'bad',url:'https://assets.public.org/a'},send:reply=>{replies.push(reply);}});
  assert.deepEqual(replies,[{type:'resource.bytes.error',id:'bad',error:'decode-failed'}]);
});
test('cancel during a private read drops all later success/error deliveries',async()=>{
  let release!:(value:any)=>void;let entered!:()=>void;const started=new Promise<void>(resolve=>{entered=resolve;});
  const replies:Readonly<Record<string,unknown>>[]=[];
  const native={async request(request:{type:string;id?:unknown}) {
    if(request.type==='resource.bytes')return {type:request.type+'.result',id:request.id,transfer:{handle:randomUUID(),length:5,mime:'text/plain'}};
    if(request.type==='resource.cancel')throw Error('no ack');
    entered();return new Promise<any>(resolve=>{release=resolve;});
  }};
  const adapter=createResourceAdapter(native,()=>()=>true);
  const run=adapter({message:{type:'resource.bytes',id:'root',url:'https://assets.public.org/a'},send:reply=>{replies.push(reply);}});
  await started;await adapter({message:{type:'resource.cancel',id:'root'},send:reply=>{replies.push(reply);}});
  release({type:'resource.__chunk.result',id:'unused',base64:'aGVsbG8='});await run;assert.deepEqual(replies,[]);
});

test('specific map PBF bytes survive app classification and trusted runtime reclassification exactly',async()=>{
  const large=glyphFile([glyphStack([glyph(65,512,512,Array((512+6)**2).fill(0))])]);
  assert(large.length>RESOURCE_LIMITS.chunkBytes);
  for(const[body,mime]of [[large,'application/x-protobuf'],[glyphFile([glyphStack(undefined,'x'.repeat(37))]),'application/x-protobuf'],[tile(),'application/vnd.mapbox-vector-tile']]as const){
    const h=harness(body),replies:Readonly<Record<string,unknown>>[]=[];
    try{
      await h.adapter({message:{type:'resource.bytes',id:'map',url:'https://assets.public.org/map'},send:reply=>{replies.push(reply);}});
      assert.equal(replies.length,1);const reply=replies[0]!;assert.equal(reply.mime,mime);
      assert.equal(reply.blob,Buffer.from(body).toString('base64'));
    }finally{h.finish();}
  }
});

test('Lean resource-cancel aborts the fetch and drops its late reply', {timeout: 5000}, async () => {
  const [request, cancel, late] = loadTrace('resource-cancel').steps.slice(3);
  const started = Promise.withResolvers<AbortSignal>();
  const body = Promise.withResolvers<Uint8Array<ArrayBuffer>>();
  const urls: string[] = [];
  const host = harness(new Uint8Array(), (url, signal) => {
    urls.push(url);
    started.resolve(signal);
    return body.promise;
  });
  const replies: object[] = [];
  const send = (reply: object) => replies.push(reply);
  try {
    const pending = host.adapter({message: request.input.msg, send});
    const signal = await started.promise;
    assert.deepEqual(urls, [request.outputs[0].call.url]);
    assert.equal(signal.aborted, false);
    await host.adapter({message: cancel.input.msg, send});
    assert.equal(cancel.outputs[0].effect.t, 'cancel');
    assert.equal(signal.aborted, true);
    body.resolve(new Uint8Array(Buffer.from(late.input.reply.outcome.body, 'base64')));
    await pending;
    assert.deepEqual(replies, [...sends(request), ...sends(cancel), ...sends(late)]);
  } finally {body.resolve(new Uint8Array()); host.finish();}
});

test('a data URL shares MIME sniffing, byte policy and encoding with the HTTPS route', async t => {
  const body = new TextEncoder().encode('{"ok":true}');
  const blob = Buffer.from(body).toString('base64');
  let fetched = 0;
  const h = harness(body, async () => {fetched++; return body;});
  t.after(h.finish);
  const replies: unknown[] = [];
  const send = (reply: unknown) => {replies.push(reply);};
  for (const [id,url] of [
    ['inline', `data:image/png;base64,${blob}`],
    ['remote', 'https://assets.public.org/example.png'],
    ['active', 'data:image/png,%3Cscript%3E%3C/script%3E'],
  ]) await h.adapter({message:{type:'resource.bytes',id,url},send});
  assert.deepEqual(replies, [
    {type:'resource.bytes.result',id:'inline',blob,mime:'application/json'},
    {type:'resource.bytes.result',id:'remote',blob,mime:'application/json'},
    {type:'resource.bytes.error',id:'active',error:'decode-failed'},
  ]);
  assert.equal(fetched,1);
});
