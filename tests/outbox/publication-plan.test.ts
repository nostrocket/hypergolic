import {loadTrace, sends} from '../reference-shell/trace.mts';
import {signedFixture} from '../reference-shell/relay-event.mts';
import {captureOutboxPublicationReceipt} from '../../src/outbox/publication-receipt.ts';
import assert from 'node:assert/strict';
import {RelayQueryBusyError} from '../../src/network/relay-query-contract.ts';
import {test} from 'node:test';
import {finalizeEvent,getPublicKey} from 'nostr-tools/pure';
import {parseOutboxPublish,outboxPublishFailure} from '../../src/outbox/publication-contract.ts';
import {parseOutboxEvent,parseOutboxQuery} from '../../src/outbox/query-contract.ts';
import {parseOutboxSubscribe} from '../../src/outbox/subscription-contract.ts';
import {createOutboxPublicationPlanner} from '../../src/outbox/publication-plan.ts';
import {parseOutboxRelayList} from '../../src/outbox/relay-list.ts';
import type {OutboxAuthorResolver,OutboxAuthorResolution} from '../../src/outbox/author-resolver.ts';
const ownKey=new Uint8Array(32).fill(37),recipientKey=new Uint8Array(32).fill(38),user=getPublicKey(ownKey),recipient=getPublicKey(recipientKey);
function list(key:Uint8Array,tags:string[][]){const author=getPublicKey(key);return parseOutboxRelayList(JSON.parse(JSON.stringify(finalizeEvent({kind:10002,created_at:1,content:'',tags},key))),author);}
const own=list(ownKey,[['r','wss://own.nostr.net','write'],['r','wss://ownread.nostr.net','read']]);
const inbox=list(recipientKey,[['r','wss://inbox.nostr.net','read'],['r','wss://recipientwrite.nostr.net','write']]);
const event={kind:1,created_at:2,content:'review exactly',tags:[['p',recipient]]};
const request={type:'outbox.publish',id:'publish-1',event};
const signal=()=>new AbortController().signal;
function setup(resolve:OutboxAuthorResolver['resolve']=async(_user,author)=>({list:author===user?own:inbox,source:'cache',incomplete:false}),timeoutMs=15000){
 const calls:string[]=[],network=['wss://fallback.nostr.net'];
 const planner=createOutboxPublicationPlanner({async resolve(...args){calls.push(args[1]);assert.equal(args[2],'publication');return resolve(...args);}},()=>({networkRelays:network,lookupRelays:['wss://lookup.nostr.net']}),timeoutMs);
 return {planner,calls,network};
}
test('publication parser freezes exact template/options and never infers p-tag inbox recipients',()=>{
 const input={...request,event:{...event,tags:event.tags.map(tag=>[...tag])},options:{toInboxes:[recipient,recipient],relays:['wss://explicit.nostr.net']}};
 const parsed=parseOutboxPublish(input,user);input.event.tags[0]![1]='f'.repeat(64);input.event.content='changed';input.options.relays[0]='wss://changed.nostr.net';
 assert.deepEqual(parsed.options.toInboxes,[recipient]);assert.equal(parsed.event.content,event.content);assert.equal(parsed.event.tags[0]?.[1],recipient);assert.deepEqual(parsed.options.relays,['wss://explicit.nostr.net']);
 assert.ok(Object.isFrozen(parsed.event.tags[0]));assert.deepEqual(parseOutboxPublish(request,user).options.toInboxes,[]);
});
test('standard publish options remain separate from read timeouts',()=>{
 const options = {toOutbox:false,toInboxes:[recipient],relays:['wss://explicit.nostr.net']};
 assert.deepEqual(parseOutboxPublish({...request,options},user).options,options);
 assert.throws(()=>parseOutboxPublish({...request,options:{...options,timeoutMs:321}},user));
 assert.throws(()=>parseOutboxPublish({...request,options:{...options,deliveryId:'obsolete-guest-id'}},user));
 const timed = {timeoutMs:321};
 const filters = [{kinds:[1]}];
 assert.equal(parseOutboxEvent({type:'outbox.getEvent',id:'read',eventId:'b'.repeat(64),options:timed}).options.timeoutMs,321);
 assert.equal(parseOutboxQuery({type:'outbox.query',id:'query',filters,options:timed}).options.timeoutMs,321);
 assert.equal(parseOutboxSubscribe({type:'outbox.subscribe',id:'subscribe',subId:'live',filters,options:timed}).options.timeoutMs,321);
});
test('malformed publication options, guest authority, auth events and accessors fail before resolution',async()=>{
 const h=setup();let invoked=false;
 for(const input of [{...request,user},{...request,options:{toOutbox:1}},{...request,options:{toInboxes:[recipient.slice(1)]}},{...request,options:{relays:['wss://127.0.0.1']}},{...request,options:{relays:Array(1)}},{...request,event:{...event,pubkey:user}},{...request,event:{...event,kind:22242}},{...request,event:{...event,kind:24242}},{...request,event:{...event,kind:27235}},{...request,options:{get relays(){invoked=true;return [];}}}])await assert.rejects(h.planner.plan(input,user,signal(),()=>{}));
 assert.equal(invoked,false);assert.equal(h.calls.length,0);
 assert.deepEqual(outboxPublishFailure(request,'required inbox unavailable'),{type:'outbox.publish.result',id:request.id,ok:false,error:'required inbox unavailable'});
});
test('complete own writes, required inbox reads and explicit union receive immutable source labels for one event',async()=>{
 const h=setup(),plan=await h.planner.plan({...request,options:{toInboxes:[recipient],relays:['wss://own.nostr.net','wss://explicit.nostr.net']}},user,signal(),()=>{});
 assert.deepEqual(plan.event.destinations,['wss://own.nostr.net/','wss://inbox.nostr.net/','wss://explicit.nostr.net/']);assert.deepEqual(plan.requiredInboxes,['wss://inbox.nostr.net/']);
 assert.deepEqual(plan.destinations[0]?.sources,[{kind:'own',author:user},{kind:'explicit'}]);assert.equal(plan.ownSource,'nip65');assert.equal(plan.ancillary,null);
});
test('missing or incomplete required inbox blocks review effects even when own/explicit destinations exist',async()=>{
 for(const result of [null,{list:inbox,source:'nip65' as const,incomplete:true},{list:list(recipientKey,[]),source:'cache' as const,incomplete:false}]){
  let signer=0,send=0;const h=setup(async(_u,author)=>{if(author===user)return {list:own,source:'cache',incomplete:false};if(!result)throw Error('offline');return result;});
  await assert.rejects(h.planner.plan({...request,options:{toInboxes:[recipient],relays:['wss://explicit.nostr.net']}},user,signal(),()=>{}).then(()=>{signer++;send++;}),/required inbox unavailable/);assert.equal(signer,0);assert.equal(send,0);
 }
});
test('required fanout overflow is a failure before review and is never silently truncated',async()=>{
 const many=list(recipientKey,Array.from({length:16},(_,i)=>['r',`wss://relay${i}.nostr.net`,'read']));const h=setup(async(_u,author)=>({list:author===user?own:many,source:'cache',incomplete:false}));
 await assert.rejects(h.planner.plan({...request,options:{toInboxes:[recipient]}},user,signal(),()=>{}),/policy denied/);
});
test('oversized verified own or required inbox routes deny publication without fallback or truncation',async()=>{
 const tags=Array.from({length:19},(_,i)=>['r',`wss://relay${i}.nostr.net`]);
 const ownLarge=list(ownKey,tags),inboxLarge=list(recipientKey,tags);
 const h=setup(async(_u,author)=>({list:author===user?ownLarge:inboxLarge,source:'cache',incomplete:false}));
 await assert.rejects(h.planner.plan(request,user,signal(),()=>{}),/policy denied/);
 await assert.rejects(h.planner.plan({...request,options:{toOutbox:false,toInboxes:[recipient]}},user,signal(),()=>{}),/policy denied/);
});
test('missing own list uses labelled Network fallback',async()=>{
 const h=setup(async()=>{throw Error('offline');}),plan=await h.planner.plan(request,user,signal(),()=>{});
 assert.equal(plan.ownSource,'network-fallback');assert.deepEqual(plan.event.destinations,['wss://fallback.nostr.net/']);assert.deepEqual(plan.destinations[0]?.sources,[{kind:'network-fallback',author:user}]);assert.equal(plan.ancillary,null);
});
test('signed empty own list revokes older destinations with Network fallback',async()=>{
 const empty=list(ownKey,[]),h=setup(async()=>({list:empty,source:'cache',incomplete:false})),plan=await h.planner.plan(request,user,signal(),()=>{});
 assert.equal(plan.ownSource,'network-fallback');assert.equal(plan.ancillary,null);assert.deepEqual(plan.event.destinations,['wss://fallback.nostr.net/']);
});
test('explicit-only publication skips own relay discovery',async()=>{
 const input={...request,options:{toOutbox:false,relays:['wss://explicit.nostr.net']}};
 const h=setup(),plan=await h.planner.plan(input,user,signal(),()=>{});assert.equal(plan.ownSource,'skipped');assert.deepEqual(plan.event.destinations,['wss://explicit.nostr.net/']);assert.deepEqual(h.calls,[]);
});
test('skipping own outbox does not bypass a required inbox for the selected identity',async()=>{
 const h=setup(),plan=await h.planner.plan({...request,options:{toOutbox:false,toInboxes:[user]}},user,signal(),()=>{});
 assert.deepEqual(h.calls,[user]);assert.deepEqual(plan.requiredInboxes,['wss://ownread.nostr.net/']);assert.equal(plan.ancillary,null);assert.equal(plan.ownSource,'skipped');
});
test('empty explicit-only union and unavailable own fallback fail instead of pretending publication targets',async()=>{
 const h=setup(async()=>({list:null,source:'cache',incomplete:false}));
 await assert.rejects(h.planner.plan({...request,options:{toOutbox:false}},user,signal(),()=>{}),/no publication destinations/);h.network.length=0;
 await assert.rejects(h.planner.plan({...request,options:{relays:['wss://explicit.nostr.net']}},user,signal(),()=>{}),/own fallback unavailable/);
});
test('mutation while resolving cannot change captured event, options or fallback settings',async()=>{
 let finish!:(r:OutboxAuthorResolution)=>void;const h=setup(async()=>new Promise(resolve=>{finish=resolve;}));
 const input={...request,event:{...event,tags:event.tags.map(tag=>[...tag])},options:{relays:['wss://explicit.nostr.net']}};const pending=h.planner.plan(input,user,signal(),()=>{});
 input.event.content='changed';input.event.tags[0]![1]='f'.repeat(64);input.options.relays[0]='wss://changed.nostr.net';h.network[0]='wss://changed.nostr.net';finish({list:null,source:'nip65',incomplete:false});const plan=await pending;
 assert.equal(plan.event.event.content,event.content);assert.equal(plan.event.event.tags[0]?.[1],recipient);assert.deepEqual(plan.event.destinations,['wss://fallback.nostr.net/','wss://explicit.nostr.net/']);
});
test('discovered list is authenticated again before review',async()=>{
 const bad=JSON.parse(JSON.stringify(own));bad.event.content='forged';const h=setup(async()=>({list:bad,source:'cache',incomplete:false}));await assert.rejects(h.planner.plan(request,user,signal(),()=>{}));
});
test('total deadline and abort prevent late resolution from producing a review',async()=>{
 let finish!:(r:OutboxAuthorResolution)=>void;const h=setup(async()=>new Promise(resolve=>{finish=resolve;}),10);await assert.rejects(h.planner.plan(request,user,signal(),()=>{}),/cancelled/);finish({list:own,source:'cache',incomplete:false});
 const aborted=new AbortController();aborted.abort();await assert.rejects(h.planner.plan(request,user,aborted.signal,()=>{}),/cancelled/);
});
test('owner revocation after discovery prevents immutable review creation',async()=>{
 let active=true;const h=setup(async()=>{active=false;return {list:own,source:'cache',incomplete:false};});await assert.rejects(h.planner.plan(request,user,signal(),()=>{if(!active)throw Error('revoked');}),/revoked/);
});
test('metadata resolution uses at most two workers and rejects a third concurrent publication plan',async()=>{
 let pending=0,maximum=0;const authors=Array.from({length:7},(_,i)=>getPublicKey(new Uint8Array(32).fill(i+40)));
 const h=setup(async()=>{pending++;maximum=Math.max(maximum,pending);await new Promise(resolve=>setTimeout(resolve,3));pending--;return {list:null,source:'cache',incomplete:false};});
 await assert.rejects(h.planner.plan({...request,options:{toInboxes:authors}},user,signal(),()=>{}));assert.equal(maximum,2);assert.equal(h.calls.length,8);
 const slow=setup(async()=>new Promise(()=>{}),10);const first=slow.planner.plan(request,user,signal(),()=>{}),second=slow.planner.plan(request,user,signal(),()=>{});await assert.rejects(slow.planner.plan(request,user,signal(),()=>{}),/busy/);await Promise.all([assert.rejects(first),assert.rejects(second)]);
});

test('8 KiB EVENT frame boundary counts signature overhead, escaping and UTF-8 before discovery',async()=>{
 const base={kind:1,created_at:2,content:'',tags:[]},signed=finalizeEvent({...base,tags:[]},ownKey);
 const overhead=Buffer.byteLength(JSON.stringify(['EVENT',signed]));
 const exact={...request,event:{...base,content:'x'.repeat(8192-overhead)}};
 assert.equal(Buffer.byteLength(JSON.stringify(['EVENT',finalizeEvent({...exact.event,tags:[]},ownKey)])),8192);
 const h=setup();await h.planner.plan(exact,user,signal(),()=>{});
 for(const content of [exact.event.content+'x','🌱'.repeat(2100),'\\'.repeat(4200)]){
  const denied=setup();await assert.rejects(denied.planner.plan({...request,event:{...base,content}},user,signal(),()=>{}),/publication frame too large/);assert.deepEqual(denied.calls,[]);
 }
});
test('a verified relay list too large to publish still provides routing',async()=>{
 const event=finalizeEvent({kind:10002,created_at:1,content:'x'.repeat(8192),tags:[['r','wss://own.nostr.net','write']]},ownKey);
 const big=parseOutboxRelayList(JSON.parse(JSON.stringify(event)),user),h=setup(async()=>({list:big,source:'cache',incomplete:false}));
 const plan=await h.planner.plan(request,user,signal(),()=>{});
 assert.deepEqual(plan.event.destinations,['wss://own.nostr.net/']);
 assert.equal(plan.ancillary,null);
});

test('local routing contention cannot select Network fallback', async () => {
  const h = setup(async () => { throw new RelayQueryBusyError(); });
  await assert.rejects(h.planner.plan(request, user, signal(), () => {}), /resolution busy/);
});

test('Lean outbox preserves the explicit destination and acknowledged event in the receipt', async () => {
  const [request, signedStep, ack] = loadTrace('outbox').steps.slice(4);
  const original = signedStep.input.reply.event;
  const event = signedFixture(original);
  const {planner, calls} = setup();
  // The model fills in the timestamp before signing. The planner accepts a complete template.
  const wire = {...request.input.msg, event: {...request.input.msg.event, created_at: original.created_at}};
  const plan = await planner.plan(wire, event.pubkey, signal(), () => {});
  const expected = sends(ack)[0].msg;
  assert.deepEqual(expected.event, original);
  assert.equal(expected.eventId, original.id);
  assert.deepEqual(plan.event.destinations, signedStep.outputs[0].call.relays.map((relay: string) => new URL(relay).href));
  assert.deepEqual(calls, []);
  const outcomes = ack.input.reply.acks.map(([relay, accepted]: [string, boolean]) =>
    ({relay: new URL(relay).href, eventId: event.id, status: accepted ? 'accepted' : 'rejected', reason: ''}));
  const receipt = captureOutboxPublicationReceipt(plan, event, outcomes);
  const relays = Object.fromEntries(Object.entries(expected.relays).map(([url, accepted]) => [new URL(url).href, accepted]));
  assert.deepEqual(receipt.response, {...expected, relays, event, eventId: event.id});
});

test('a neighborhood publish requires the explicit private-only target and stays out of public route discovery', async () => {
  const address = 'neighborhood://' + 'f'.repeat(64);
  const options = {toOutbox:false, relays:[address]};
  const privateRequest = {...request, options};
  assert.deepEqual(parseOutboxPublish(privateRequest,user,true).options.relays,[address]);
  assert.throws(() => parseOutboxPublish(privateRequest,user));
  for (const mixed of [{...options,toOutbox:true}, {...options,toInboxes:[recipient]}, {...options,relays:[address,'wss://public.nostr.net']}]) {
    assert.throws(() => parseOutboxPublish({...request,options:mixed},user,true));
  }
  const publicRouting = setup();
  await assert.rejects(publicRouting.planner.plan(privateRequest,user,signal(),() => {}));
  assert.deepEqual(publicRouting.calls,[]);
});
