import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {finalizeEvent} from 'nostr-tools/pure';
import {commonToolHash,commonTool} from '../../src/cvm/cvm-directory-schema.ts';
import {readCvmDirectory} from '../../src/cvm/cvm-directory-read.ts';
import {directoryReply,type DirectoryOperation} from '../../src/cvm/cvm-directory.ts';
import {verifyQueryEvent, type QueryFilter} from '../../src/network/relay-query-contract.ts';
import type {RelayQueryService} from '../../src/network/native-relay-query.ts';

const secret = Uint8Array.from({length:32},(_,i)=>i+1);
const other = secret.slice().reverse();
const relay='wss://example.com';
function event(kind:number, data:unknown, tags:string[][]=[], created_at=10, signer=secret) {
  const signed=finalizeEvent({kind,content:JSON.stringify(data),tags,created_at},signer);
  return verifyQueryEvent(JSON.parse(JSON.stringify(signed)),[{kinds:[kind],limit:32}]);
}
const input={type:'object',properties:{description:{type:'string',description:'display only'},'2':{const:2},'10':{const:10}}};
const hash=commonToolHash('hello',input);
const tool={name:'hello',inputSchema:input,_meta:{'io.contextvm/common-schema':{schemaHash:hash}}};
const tools=event(11317,{tools:[tool]},[['cap','tool:hello','0','sats'],['t','language']]);
const otherTools=event(11317,{tools:[tool]},[],10,other);
const server=event(11316,{serverInfo:{name:'Public example'},capabilities:{logging:{}}},[['pmi','test']]);
const route=event(10002,{},[['r',relay],['r','wss://send.example.com','read'],['r','wss://unused.example.com']]);
const all=[server,tools,otherTools,route];
const req=(type:string,fields:Partial<DirectoryOperation>={}):DirectoryOperation=>({type,id:'one',...fields});
test('CEP-15 hashes preserve property names, sort integer-like keys lexically, remove documentation and include output schema',()=>{
  const canon='{"inputSchema":{"properties":{"10":{"const":10},"2":{"const":2},"description":{"type":"string"}},"type":"object"},"name":"hello"}';
  assert.equal(hash,createHash('sha256').update(canon).digest('hex'));
  assert.notEqual(commonToolHash('hello',input,{type:'object'}),hash);
  assert.notEqual(commonToolHash('helo',input),hash);
  assert.equal(commonTool({...tool,description:'Copy'})?.schemaHash,hash);
  assert.equal(commonTool({...tool,inputSchema:{type:'string'}}),undefined);
  assert.equal(commonTool({name:'hello',inputSchema:input}),undefined);
});
test('local self-contained refs preserve schema identity, unresolved and external references cannot match',()=>{
  const schema={$defs:{arg:{type:'string'}},properties:{arg:{$ref:'#/$defs/arg'}}};
  assert.equal(commonToolHash('lookup',schema),commonToolHash('lookup',{...schema,title:'test'}));
  assert.throws(()=>commonToolHash('lookup',{$ref:'#/$defs/missing'}));
  assert.throws(()=>commonToolHash('lookup',{$ref:'https://example.com/schema'}));
});
test('discovery combines the newest signed announcement of each requested kind; directional relay hints and pricing stay scoped',()=>{
  const result=directoryReply(req('cvm.discover',{query:{kinds:[11317],limit:1}}),[tools,server,route],[relay,'wss://send.example.com']);
  assert.deepEqual(result.servers,[{pubkey:tools.pubkey,relays:[relay],capabilities:['tools'],paymentRequired:false}]);
  const serverOnly=directoryReply(req('cvm.discover',{query:{kinds:[11316]}}),all,[relay]);
  assert.deepEqual(serverOnly.servers,[{pubkey:server.pubkey,relays:[relay],name:'Public example',capabilities:['logging']}]);
  const newList=event(11317,{tools:[{name:'other'}]},[['cap','tool:other','0-10','sats']],11);
  assert.deepEqual(directoryReply(req('cvm.discover'),[tools,newList],[]).servers,[{pubkey:tools.pubkey,capabilities:['tools'],paymentRequired:true}]);
});
test('registry hash overrides family, grouping only schema-verified providers; stale or mismatching content cannot match',()=>{
  const entry={family:'hello/'+hash.slice(0,24),schemaHashes:[hash],tools:[commonTool(tool)],
    providers:[...new Set([tools.pubkey,otherTools.pubkey])].sort().map(pubkey=>({pubkey,...(pubkey===tools.pubkey?{relays:[relay]}:{})}))};
  assert.deepEqual(directoryReply(req('cvm.registry.list',{query:{schemaHash:hash,family:'another shell',category:'language'}}),all,[relay]).entries,[entry]);
  assert.deepEqual(directoryReply(req('cvm.registry.describe',{selector:{family:entry.family},options:{server:{pubkey:otherTools.pubkey}}}),all,[relay]).entry,{...entry,providers:[{pubkey:otherTools.pubkey}]});
  assert.deepEqual(directoryReply(req('cvm.registry.has',{selector:{schemaHash:hash}}),[tools,event(11317,{tools:[]},[],11)],[]).providers,[]);
  assert.throws(()=>directoryReply(req('cvm.registry.describe',{selector:{schemaHash:hash},options:{server:{pubkey:'1'.repeat(64)}}}),all,[]),/provider unavailable/);
  assert.throws(()=>directoryReply(req('cvm.registry.describe',{selector:{family:'not here'}}),all,[]),/family not found/);
});
test('reader queries configured peers only, rejects unknown kinds before network, and keeps search and arbitrary tool inputs local',async()=>{
  const filters:QueryFilter[]=[];
  const query:RelayQueryService={destinations:()=>[relay],async query(){throw Error('unexpected');}, async queryDetailed([filter],signal,active,options){
    active(); filters.push(filter);assert.equal(signal.aborted,false);assert.deepEqual(options?.onlyRelays,[relay]);
    const kinds=filter.kinds as number[];
    return {events:all.filter(e=>kinds.includes(e.kind)).map(event=>({event})),incomplete:false};
  }};
  const read=(op:unknown)=>readCvmDirectory(query,op,new AbortController().signal,()=>{});
  assert.deepEqual((await read(req('cvm.discover',{query:{kinds:[]}}))).servers,[]);
  await assert.rejects(read(req('cvm.discover',{query:{kinds:[30001]}})),/unsupported kind/);
  await assert.rejects(read(req('cvm.discover',{query:{relays:['wss://other.example.com']}})),/policy denied/);
  await assert.rejects(read(req('cvm.registry.call',{selector:{schemaHash:hash},...{tool:'hello'}})),/invalid request/);
  assert.equal(filters.length,0);
  const result=await read(req('cvm.discover',{query:{kinds:[11316],search:'example',relays:[relay]}}));
  assert.equal((result.servers as unknown[]).length,1);assert.deepEqual(filters.map(f=>f.kinds),[[11316],[10002]]);
  assert.ok(filters.every(f=>!Object.hasOwn(f,'search')));
});
