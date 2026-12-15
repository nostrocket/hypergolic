import assert from 'node:assert/strict';
import {test} from 'node:test';
import {finalizeEvent} from 'nostr-tools/pure';
import {FeedNotices} from '../../src/network/feed-notices.ts';
import {createOutboxSubscriptions} from '../../src/outbox/subscriptions.ts';
import {parseOutboxSubscribe,parseOutboxClose,type OutboxSubscriptionMessage} from '../../src/outbox/subscription-contract.ts';
import {parseRelaySubscribe} from '../../src/network/relay-subscription-contract.ts';
import {QUERY_LIMITS} from '../../src/network/relay-query-contract.ts';
import type {NativeRelayStreamPort} from '../../src/network/relay-subscriptions.ts';
import type {NativeRegistration} from '../../src/runtime/capability-protocol.ts';
import type {OutboxReadService} from '../../src/outbox/read-service.ts';
const key=new Uint8Array(32);key[31]=7;
const signed=(content:string)=>JSON.parse(JSON.stringify(finalizeEvent({kind:1,created_at:1,tags:[],content},key)));
const owner=(generation='outbox-1'):NativeRegistration=>({sessionId:generation,generation,epoch:0,user:'1'.repeat(64),publisher:'2'.repeat(64),appId:'feed-lab',version:'3'.repeat(64),instanceId:generation,fixture:'feed-lab',domains:['outbox','relay']});
const input=(subId='live',limit=1)=>({type:'outbox.subscribe',id:'request-'+subId,subId,filters:{kinds:[1],limit:8},options:{limit,timeoutMs:1000}});
const close=(subId='live')=>({type:'outbox.close',id:'close-'+subId,subId});
const flush=()=>new Promise(resolve=>setTimeout(resolve,5));
function harness(relays=['wss://one.nostr.net'],notices?:FeedNotices) {
  let sequence=0,active=true,routes=relays;
  const calls:{url:string;sub:string;id:string;wire:string;stopped:number;failed:()=>void;frame:(text:string)=>void}[]=[],messages:OutboxSubscriptionMessage[]=[],plans:{refresh:boolean;signal:AbortSignal}[]=[];
  const port:NativeRelayStreamPort={newInstanceId:()=>`00000000-0000-4000-8000-${String(++sequence).padStart(12,'0')}`,open(id,url,wire,sub,frame,failed){const call={url,sub,id,wire,frame,failed,stopped:0};calls.push(call);return()=>{call.stopped++;};}};
  const reads:OutboxReadService={async query(){throw Error('wrong service');},async plan(_input,user,signal,assertActive,refresh){assert.equal(user,owner().user);assertActive();plans.push({refresh:!!refresh,signal});return {relays:routes,source:'cache',missingAuthors:[],incomplete:false};}};
  const manager=createOutboxSubscriptions(port,reads,notices),session=manager.session({registration:owner(),assertActive(){if(!active)throw Error('identity changed');}});
  const send=(message:OutboxSubscriptionMessage)=>{messages.push(message);return true;};
  const event=(index:number,content:string)=>calls[index]!.frame(JSON.stringify(['EVENT',calls[index]!.sub,signed(content)]));
  const eose=(index:number)=>calls[index]!.frame(JSON.stringify(['EOSE',calls[index]!.sub]));
  return {manager,session,reads,calls,messages,plans,send,event,eose,setRoutes(value:string[]){routes=value;},setActive(value:boolean){active=value;}};
}
test('Outbox subscription parsers preserve bounded options and reject authority, encrypted kinds and forged close fields',()=> {
  const request=parseOutboxSubscribe(input());assert.equal(request.options.limit,1);assert.ok(Object.isFrozen(request.filters));
  assert.deepEqual(parseOutboxClose(close()),close());
  for(const patch of [{user:'1'.repeat(64)},{subId:''},{options:{relays:['wss://127.0.0.1']}},{filters:{kinds:[1059]}},{filters:{kinds:[4]}}])assert.throws(()=>parseOutboxSubscribe({...input(),...patch}));
  assert.throws(()=>parseOutboxClose({...close(),epoch:1}));
});
test('planned fanout retains every validated relay, globally caps backfill and keeps delivering after private EOSE',async()=> {
  const h=harness(['wss://one.nostr.net','wss://two.nostr.net','wss://three.nostr.net']);
  try {
    h.session.subscribe(input(),h.send,'native-token');await flush();assert.equal(h.calls.length,3);
    h.event(0,'stored');h.event(1,'stored');h.event(1,'second stored');
    assert.equal(h.messages.filter(m=>m.type==='outbox.event').length,1);
    for(let i=0;i<3;i++)h.eose(i);
    h.event(1,'future one');h.event(2,'future two');
    assert.deepEqual(h.messages.map(m=>m.type),['outbox.event','relay.eose','outbox.event','outbox.event']);
    const first=h.messages[0];assert.ok(first?.type==='outbox.event');assert.deepEqual(first.result.sidecar?.relayHints,['wss://one.nostr.net']);
    assert.ok(h.messages.every(m=>!m.type.startsWith('outbox.eose')));
  }finally{h.manager.revokeAll();}
});
test('five Outbox filters share a single REQ and deliver a live event matching only the fifth', async () => {
  const h = harness();
  const filters = [2, 3, 5, 6, 1].map(kind => ({kinds: [kind], limit: 1}));
  try {
    assert.throws(() => h.session.subscribe({...input('six'), filters: [...filters, {kinds: [7]}]}, h.send, 'native-token'));
    assert.throws(() => parseRelaySubscribe({type: 'relay.subscribe', id: 'raw', subId: 'raw', filters}));
    assert.equal(h.plans.length, 0);
    h.session.subscribe({...input(), filters}, h.send, 'native-token');
    await flush();
    assert.equal(h.calls.length, 1);
    const [call] = h.calls;
    assert.deepEqual(JSON.parse(call!.wire), ['REQ', call!.sub, ...filters]);
    h.eose(0);
    h.event(0, 'fifth filter');
    assert.deepEqual(h.messages.map(message => message.type), ['relay.eose', 'outbox.event']);
    const last = h.messages.at(-1);
    assert.ok(last?.type === 'outbox.event');
    assert.equal(last.result.event.content, 'fifth filter');
  } finally { h.manager.revokeAll(); }
});

test('larger subscription limits keep native backfill bounded and preserve live delivery',async()=> {
  const h=harness();
  try {
    const large={...input('large',128),filters:{kinds:[1],limit:500}};
    h.session.subscribe(large,h.send,'native-token');await flush();
    const call=h.calls[0]!;
    assert.deepEqual(JSON.parse(call.wire),['REQ',call.sub,{kinds:[1],limit:QUERY_LIMITS.events}]);
    for(let index=0;index<=QUERY_LIMITS.events;index++)h.event(0,'backfill-'+index);
    assert.equal(h.messages.length,QUERY_LIMITS.events);
    h.eose(0);h.event(0,'live');
    assert.deepEqual(h.messages.slice(QUERY_LIMITS.events).map(message=>message.type),['relay.eose','outbox.event']);
  }finally{h.manager.revokeAll();}
});
test('zero stored backfill still permits future signed events including a filter with limit zero',async()=> {
  const h=harness();try {
    h.session.subscribe({...input('live',0),filters:{kinds:[1],limit:0}},h.send,'native-token');await flush();
    h.event(0,'stored');assert.equal(h.messages.length,0);h.eose(0);h.event(0,'live');
    assert.deepEqual(h.messages.map(m=>m.type),['relay.eose','outbox.event']);
  }finally{h.manager.revokeAll();}
});
test('native background stops sockets and return refreshes metadata before reconnecting new destinations under the same handle',async()=> {
  const h=harness();try {
    h.session.subscribe(input(),h.send,'native-token');await flush();h.event(0,'stored');h.eose(0);
    h.manager.setForeground(false);assert.equal(h.calls[0]!.stopped,1);h.event(0,'late background');
    h.setRoutes(['wss://replacement.nostr.net']);h.manager.setForeground(true);await flush();
    assert.equal(h.calls.length,2);assert.equal(h.calls[1]!.url,'wss://replacement.nostr.net');assert.notEqual(h.calls[0]!.id,h.calls[1]!.id);
    assert.deepEqual(h.plans.map(p=>p.refresh),[false,true]);h.event(0,'stale socket');h.event(1,'stored');h.eose(1);h.event(1,'new live');
    assert.equal(h.messages.filter(m=>m.type==='outbox.event').length,2);assert.ok(h.messages.every(m=>m.subId==='live'));
  }finally{h.manager.revokeAll();}
});
test('close, identity change and owner revoke while suspended prevent fresh discovery and reconnect',async()=> {
  for(const mode of ['close','identity','revoke']) {
    const h=harness();h.session.subscribe(input(),h.send,'native-token');await flush();h.manager.setForeground(false);
    if(mode==='close')h.session.close(close());else if(mode==='identity')h.setActive(false);else h.session.revoke();
    h.manager.setForeground(true);await flush();assert.equal(h.calls.length,1);h.manager.revokeAll();
  }
});
test('revocation during pending metadata never opens a socket; reused caller IDs and route overflow fail before transport',async()=> {
  const h=harness();let complete!:()=>void;
  h.reads.plan=async (_input,_user,_signal,active)=>{await new Promise<void>(resolve=>{complete=resolve;});active();return {relays:['wss://one.nostr.net'],source:'cache',missingAuthors:[],incomplete:false};};
  h.session.subscribe(input(),h.send,'native-token');await flush();h.session.close(close());complete();await flush();assert.equal(h.calls.length,0);
  assert.throws(()=>h.session.subscribe(input(),h.send,'native-token'));h.manager.revokeAll();
  const many=harness(Array.from({length:17},(_,i)=>`wss://relay${i}.nostr.net`));many.session.subscribe(input(),many.send,'native-token');await flush();
  assert.equal(many.calls.length,0);assert.equal(many.messages[0]?.type,'outbox.closed');many.manager.revokeAll();
});
test('initial transport timeout closes explicitly without inventing an Outbox EOSE',async()=> {
  const h=harness();try {
    h.session.subscribe({...input(),options:{limit:1,timeoutMs:25}},h.send,'native-token');await flush();await new Promise(resolve=>setTimeout(resolve,30));
    assert.equal(h.messages.at(-1)?.type,'outbox.closed');assert.equal(h.calls[0]?.stopped,1);
  }finally{h.manager.revokeAll();}
});

test('several owners share two metadata slots; close removes queued intent without opening a socket',async()=> {
  const h=harness();const resolvers:{complete:()=>void;signal:AbortSignal}[]=[];
  h.reads.plan=async (_input,_user,signal,active)=>{await new Promise<void>((resolve,reject)=>{resolvers.push({complete:resolve,signal});signal.addEventListener('abort',()=>reject(Error('aborted')),{once:true});});active();return {relays:['wss://one.nostr.net'],source:'cache',missingAuthors:[],incomplete:false};};
  const second=h.manager.session({registration:owner('outbox-2'),assertActive(){}});
  try {
    h.session.subscribe(input('first'),h.send,'token-first');h.session.subscribe(input('second'),h.send,'token-second');second.subscribe(input('queued'),h.send,'token-queued');
    await flush();assert.equal(resolvers.length,2);second.close(close('queued'));resolvers[0]!.complete();resolvers[1]!.complete();await flush();
    assert.equal(resolvers.length,2);assert.equal(h.calls.length,2);
  }finally{h.manager.revokeAll();}
});

test('a refreshed subscription resumes while its sibling is still resolving', async () => {
  const h = harness();
  let release!: () => void;
  const waiting = new Promise<void>(resolve => { release = resolve; });
  try {
    h.session.subscribe(input('first'), h.send, 'token-1');
    h.session.subscribe(input('second'), h.send, 'token-2');
    await flush();
    assert.equal(h.calls.length, 2);
    h.manager.setForeground(false);
    const plan = h.reads.plan!;
    h.reads.plan = async (...args) => {
      if ((args[0] as { id: string }).id === 'request-first') await waiting;
      return plan(...args);
    };
    h.manager.setForeground(true);
    await flush();
    assert.equal(h.calls.length, 3);
    release();
    await flush();
    assert.equal(h.calls.length, 4);
  } finally { release(); h.manager.revokeAll(); }
});

test('network changes cancel pending routing, revalidate routes and skip previously refused peers',async t=>{
  const h=harness(['wss://one.nostr.net','wss://two.nostr.net']);
  const settle=async()=>{for(let turn=0;turn<6;turn++)await Promise.resolve();};
  t.mock.timers.enable({apis:['setTimeout']});
  try {
    h.manager.setNetwork(true,1);
    h.session.subscribe(input(),h.send,'token');
    await settle();
    const peer=h.calls[0]!;
    peer.frame(JSON.stringify(['CLOSED',peer.sub,'restricted: denied']));
    h.eose(1);
    h.manager.setNetwork(false,2);
    assert.ok(h.calls.every(c=>c.stopped===1));
    h.manager.setNetwork(true,3);
    h.manager.setNetwork(false,4);
    t.mock.timers.tick(1000);await settle();assert.equal(h.plans.length,1);
    h.manager.setNetwork(true,5);
    t.mock.timers.tick(300);await settle();
    assert.deepEqual(h.plans.map(p=>p.refresh),[false,true]);
    assert.deepEqual(h.calls.map(c=>c.url),['wss://one.nostr.net','wss://two.nostr.net','wss://two.nostr.net']);
    h.manager.setNetwork(true,6);
    h.session.close(close());
    t.mock.timers.tick(300);await settle();
    assert.equal(h.calls.length,3);assert.equal(h.plans.length,2);
  } finally {h.manager.revokeAll();}
});

test('a lost path aborts the outstanding Outbox plan and ignores late routes while offline',async()=>{
  const h=harness();
  let complete!:()=>void,signal!:AbortSignal;
  h.reads.plan=async(_input,_user,operation)=>{
    signal=operation;
    await new Promise<void>(resolve=>{complete=resolve;});
    return {relays:['wss://one.nostr.net'],source:'cache',missingAuthors:[],incomplete:false};
  };
  try {
    h.session.subscribe(input(),h.send,'token');await flush();
    h.manager.setNetwork(false,1);assert.equal(signal.aborted,true);
    complete();await flush();
    assert.equal(h.calls.length,0);assert.deepEqual(h.messages,[]);
    h.manager.setNetwork(true,2);
    h.session.revoke();
  } finally {h.manager.revokeAll();}
});

test('Outbox path changes preserve retry exhaustion and Restart resolves current routes without restoring refused peers',async t=>{
  t.mock.method(Math,'random',()=>0.5);
  const notices=new FeedNotices();
  const h=harness(['wss://one.nostr.net','wss://two.nostr.net'],notices);
  const settle=async()=>{for(let turn=0;turn<6;turn++)await Promise.resolve();};
  t.mock.timers.enable({apis:['setTimeout']});
  try {
    h.manager.setNetwork(true,1);
    h.session.subscribe({...input(),options:{limit:1,timeoutMs:15_000}},h.send,'token');
    await settle();
    const denied=h.calls[0]!;
    denied.frame(JSON.stringify(['CLOSED',denied.sub,'auth-required: challenge']));
    for(let index=1;index<=6;index++){
      h.eose(index);h.calls[index]!.failed();
      if(index===6)break;
      h.manager.setNetwork(true,index+1);
      t.mock.timers.tick(300); await settle();
      t.mock.timers.tick(750*2**(index-1));
    }
    assert.equal(h.calls.length,7);
    assert.ok(notices.getSnapshot()[0]?.restart);
    h.manager.setForeground(false);h.manager.setForeground(true);await settle();
    assert.equal(h.plans.length,6);
    h.setRoutes(['wss://one.nostr.net','wss://new.nostr.net']);
    notices.getSnapshot()[0]!.restart!();await settle();
    assert.equal(h.plans.length,7);
    assert.equal(h.plans.at(-1)?.refresh,true);
    assert.equal(h.calls[7]!.url,'wss://new.nostr.net');
    h.eose(7);h.event(7,'fresh');
    assert.equal(h.messages.at(-1)?.type,'outbox.event');
    h.session.close(close());assert.deepEqual(notices.getSnapshot(),[]);
  } finally {h.manager.revokeAll();}
});
