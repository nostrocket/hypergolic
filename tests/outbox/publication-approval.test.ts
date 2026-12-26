import {authorityEvents} from '../../src/runtime/authority-events.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {finalizeEvent,getPublicKey} from 'nostr-tools/pure';
import {ApprovalService,PublicationUncertainError,type NativeTakenApproval,type NativeApprovalLease,type NativeApprovalLeasePort,type ApprovalOrigin} from '../../src/security/approval-service.ts';
import {createOutboxPublicationPlanner,type OutboxPublicationPlan} from '../../src/outbox/publication-plan.ts';
import {parseOutboxPublish} from '../../src/outbox/publication-contract.ts';
import {parseOutboxRelayList} from '../../src/outbox/relay-list.ts';
import type {OutboxAuthorResolver} from '../../src/outbox/author-resolver.ts';
import type {RelayOutcome} from '../../src/network/relay-service.ts';
import {randomBytes,createHash,randomUUID} from 'node:crypto';
import {DiskSQLite} from '../storage/harness.ts';
import {createNeighborCatalog} from '../../src/neighbor/catalog.ts';
import {openCatalogStorage} from '../../src/neighbor/catalog-storage.ts';
import type {NativeRegistration} from '../../src/runtime/capability-protocol.ts';
import {REVIEWED_DATA_ACCESS} from '../../src/runtime/reviewed-data-access.ts';
import {createDurableDelivery, type DurableDelivery} from '../../src/outbox/durable-delivery.ts';
import {openDeliveryStore} from '../../src/outbox/delivery-store.ts';
const secret=new Uint8Array(32).fill(37),recipientSecret=new Uint8Array(32).fill(38),user=getPublicKey(secret),recipient=getPublicKey(recipientSecret);
const template={kind:1,created_at:2,tags:[],content:'exact review'};
const own=parseOutboxRelayList(JSON.parse(JSON.stringify(finalizeEvent({kind:10002,created_at:1,tags:[['r','wss://own.nostr.net','write']],content:''},secret))),user);
const inbox=parseOutboxRelayList(JSON.parse(JSON.stringify(finalizeEvent({kind:10002,created_at:1,tags:[['r','wss://inbox.nostr.net','read']],content:''},recipientSecret))),recipient);
const origin=(sessionId:string):ApprovalOrigin=>({sessionId,generation:sessionId,epoch:1,user,publisher:'a'.repeat(64),appId:'fixture',version:'b'.repeat(64),instanceId:sessionId});
const sign=(event:any)=>JSON.parse(JSON.stringify(finalizeEvent({...event,tags:event.tags.map((tag:string[])=>[...tag])},secret)));
class Native implements NativeApprovalLeasePort {
 nearbySigningDisposition?: NativeApprovalLeasePort['nearbySigningDisposition'];
 bindNeighborDestination?:NativeApprovalLeasePort['bindNeighborDestination'];
 states=new Map<NativeApprovalLease,{live:boolean;approved:boolean;plan?:OutboxPublicationPlan}>();requests=new Map<string,NativeTakenApproval>();responses:(string|null)[]=[];sent:{group:string;event:any;relays:readonly string[]}[]=[];allowPrepare=true;
 primary:RelayOutcome['status']='accepted';malformed=false;
 issue(token:string,options:unknown={toInboxes:[recipient]},registration?:NativeRegistration,event:unknown=template){const lease={},request=parseOutboxPublish({type:'outbox.publish',id:token,event,options},user,registration?.domains.includes('neighbor'));this.states.set(lease,{live:true,approved:false});this.requests.set(token,{lease,origin:registration??origin(token),requestId:token,event:request.event,outboxRequest:request,outboxRegistration:registration});return lease;}
 state(lease:NativeApprovalLease){return this.states.get(lease)!;}
 take(token:string){const taken=this.requests.get(token)??null;this.requests.delete(token);return taken;}
 isLive(lease:NativeApprovalLease){return this.state(lease).live;}
 mayReview(lease:NativeApprovalLease){const row=this.state(lease);return row.live&&!row.approved&&!!row.plan;}
 prepareOutbox(lease:NativeApprovalLease,plan:OutboxPublicationPlan){if(!this.allowPrepare)return false;this.state(lease).plan=plan;return true;}
 failOutbox(lease:NativeApprovalLease,error:string){this.state(lease).live=false;this.responses.push(JSON.stringify({type:'outbox.publish.result',ok:false,error}));}
 approveOnce(lease:NativeApprovalLease){if(!this.mayReview(lease))return false;this.state(lease).approved=true;return true;}
 isApproved(lease:NativeApprovalLease){const row=this.state(lease);return row.live&&row.approved;}
 cancel(lease:NativeApprovalLease){this.state(lease).live=false;}
 dismiss(lease:NativeApprovalLease){this.cancel(lease);}
 resume(){}
 finish(lease:NativeApprovalLease,response:string|null=null){this.state(lease).live=false;this.responses.push(response);}
 async publishOutbox(_lease:NativeApprovalLease,group:'primary'|'relay-list',event:any,relays:readonly string[]){this.sent.push({group,event,relays});return relays.map(relay=>({relay,eventId:this.malformed?'wrong':event.id,status:relay.includes('inbox')?this.primary:'accepted' as const,reason:''}));}
}
function harness(resolve:OutboxAuthorResolver['resolve']=async(_user,author)=>({list:author===user?own:inbox,source:'cache',incomplete:false}), delivery?: DurableDelivery){
 const native=new Native();let signs=0;const discoveries:string[]=[];
 const planner=createOutboxPublicationPlanner({async resolve(...args){discoveries.push(args[1]);return resolve(...args);}},()=>({networkRelays:['wss://fallback.nostr.net'],lookupRelays:['wss://lookup.nostr.net']}));
 const service=new ApprovalService(native,{assertActive(_origin,domain){assert.equal(domain,'outbox');}},{async sign(snapshot){signs++;return sign(snapshot.event);},async publishEvent(){throw Error('Outbox used legacy JS publisher');}},planner,undefined,undefined,delivery);
 return {native,service,discoveries,signs:()=>signs};
}
async function settled(h:ReturnType<typeof harness>,token='one'){
 h.service.enqueue(token,[]);h.service.focus(token);for(let i=0;i<20&&!h.service.getSnapshot().current&&h.service.getSnapshot().pending;i++)await new Promise(resolve=>setTimeout(resolve,1));return h.service.getSnapshot().current;
}
test('required inbox ACKs govern primary success, and only the reviewed event is signed and sent',async()=>{
 const h=harness();h.native.issue('one');const item=await settled(h);assert.ok(item?.outbox);assert.equal(item.outbox.ancillary,null);assert.equal(h.signs(),0);assert.equal(h.native.sent.length,0);
 const rows=await h.service.approve(item.id),receipt=h.service.outboxReceipt(rows)!;assert.equal(h.signs(),1);assert.equal(h.native.sent.length,1);assert.equal(receipt.primary.ok,true);
 assert.equal(h.native.sent[0]?.event.id,receipt.primary.event.id);assert.equal(JSON.parse(h.native.responses[0]!).ok,true);await assert.rejects(h.service.approve(item.id));
});
test('unknown required inbox stays unknown, has no false rejection in the wire map and cannot be satisfied by own acceptance',async()=>{
 const h=harness();h.native.primary='unknown';h.native.issue('one');const item=await settled(h),rows=await h.service.approve(item!.id),receipt=h.service.outboxReceipt(rows)!;
 assert.equal(receipt.primary.ok,false);assert.equal(receipt.primary.outcomes[1]?.status,'unknown');assert.equal(receipt.response.error,'publication result unknown');assert.deepEqual(receipt.response.relays,{'wss://own.nostr.net/':true});assert.equal(receipt.response.event,undefined);
 assert.equal(receipt.response.eventId,h.native.sent[0]?.event.id);
});
test('rejected required inbox is a known failure even if an unrelated own relay accepted',async()=>{
 const h=harness();h.native.primary='rejected';h.native.issue('one');const item=await settled(h),rows=await h.service.approve(item!.id),receipt=h.service.outboxReceipt(rows)!;
 assert.equal(receipt.primary.ok,false);assert.equal(receipt.response.relays['wss://inbox.nostr.net/'],false);assert.equal(receipt.response.error,'required inbox relay did not accept the event');
});
test('explicit-only opt-out skips own relay lookup and sends just the reviewed primary event',async()=>{
 const h=harness();h.native.issue('one',{toOutbox:false,relays:['wss://explicit.nostr.net']});const item=await settled(h);assert.equal(item?.outbox?.ancillary,null);assert.equal(h.discoveries.length,0);
 const rows=await h.service.approve(item!.id);assert.equal(h.native.sent.length,1);assert.equal(h.signs(),1);assert.equal(h.service.outboxReceipt(rows)?.primary.ok,true);
});
test('missing required inbox finishes with finite error without review, signing or transport',async()=>{
 const h=harness(async(_u,author)=>{if(author!==user)throw Error('offline');return {list:own,source:'cache',incomplete:false};});h.native.issue('one');assert.equal(await settled(h),null);assert.equal(h.service.getSnapshot().pending,0);assert.equal(h.signs(),0);assert.equal(h.native.sent.length,0);assert.equal(JSON.parse(h.native.responses[0]!).error,'required inbox unavailable');
});
test('native prepare refusal never enables review or signing',async()=>{
 const h=harness();h.native.allowPrepare=false;h.native.issue('one');assert.equal(await settled(h),null);assert.equal(h.signs(),0);assert.equal(h.native.sent.length,0);
});
test('background, close and revision revoke unresolved preparation before late routing can create review',async()=>{
 for(const action of ['background','close','revision'] as const){let finish!:()=>void;const h=harness(async()=>{await new Promise<void>(resolve=>{finish=resolve;});return {list:own,source:'cache',incomplete:false};});h.native.issue('one',{});h.service.enqueue('one',[]);h.service.focus('one');assert.equal(h.service.getSnapshot().pending,1);
 if(action==='background')h.service.background();else if(action==='close')h.service.close('one');else h.service.revisionChanged(2);finish();await new Promise(resolve=>setTimeout(resolve,1));assert.equal(h.service.getSnapshot().pending,0);assert.equal(h.service.getSnapshot().current,null);assert.equal(h.signs(),0);assert.equal(h.native.sent.length,0);}
});
test('native lease expiry during discovery cancels preparation and suppresses late review',async()=>{
 let finish!:()=>void;const h=harness(async()=>{await new Promise<void>(resolve=>{finish=resolve;});return {list:own,source:'cache',incomplete:false};}),lease=h.native.issue('one',{});h.service.enqueue('one',[]);h.native.state(lease).live=false;authorityEvents.changed();assert.equal(h.service.getSnapshot().pending,0);finish();await new Promise(resolve=>setTimeout(resolve,1));assert.equal(h.service.getSnapshot().pending,0);assert.equal(h.signs(),0);
});
test('malformed primary native receipts report the unknown outcome',async()=>{
 const h=harness();h.native.malformed=true;h.native.issue('one');const item=await settled(h);await assert.rejects(h.service.approve(item!.id),PublicationUncertainError);assert.equal(h.native.sent.length,1);
 assert.deepEqual(JSON.parse(h.native.responses[0]!),{type:'outbox.publish.result',id:'one',ok:false,error:'publication result unknown'});
});
test('native bridge hooks are mandatory; no legacy JS transport fallback is permitted',()=>{
 const h=harness();h.native.issue('one');h.native.prepareOutbox=undefined as any;assert.equal(h.service.enqueue('one',[]),false);assert.equal(h.service.getSnapshot().pending,0);assert.equal(h.signs(),0);assert.equal(h.native.sent.length,0);
});

test('private Outbox returns revoked for a withdrawn route and preserves dispatch uncertainty',async()=>{
  const address = 'neighborhood://' + 'c'.repeat(64);
  const registration: NativeRegistration = {...origin('private'),fixture:'published',domains:['outbox','neighbor']};
  for (const status of ['unknown','cancelled-before-send'] as const) {
    const h = harness();
    h.native.bindNeighborDestination = async () => {};
    h.native.publishOutbox = async (_lease,group,event,relays) => {
      h.native.sent.push({group,event,relays});
      return [{relay:address,eventId:event.id,status,reason:'revoked'}];
    };
    h.native.issue('private',{relays:[address],toOutbox:false},registration);
    const item = await settled(h,'private');
    assert.ok(item);
    const outcomes = await h.service.approve(item.id);
    assert.deepEqual(outcomes.map(row => [row.status,row.reason]),[[status,'revoked']]);
    assert.deepEqual(JSON.parse(h.native.responses[0]!),{
      type:'outbox.publish.result',id:'private',ok:false,error:'revoked',
      relays:status === 'unknown' ? {} : {[address]:false},
      ...(status === 'unknown' ? {eventId:outcomes[0]!.eventId} : {}),
    });
    assert.equal(h.signs(),1);
    assert.equal(h.native.sent.length,1);
    assert.deepEqual(h.discoveries,[]);
  }
});

test('a reopened napplet can publish to its saved address without another list request or public relay discovery',async t=>{
  const disk=new DiskSQLite(),random=()=>randomBytes(32).toString('hex');
  const open=async()=>createNeighborCatalog(await openCatalogStorage(disk,'android',random),async v=>createHash('sha256').update(v).digest('hex'),random);
  const registration:NativeRegistration={...origin('resume'),fixture:'published',domains:['outbox','neighbor']};
  const owner={...registration,assertActive(){}};
  const first=await open();
  const room=await first.create(owner,{name:'Workshop',autoAccept:true});
  const wire=(await first.resolve(owner,room.address)).wireKey;
  await first.close();
  const catalog=await open();t.after(async()=>{await catalog.close();disk.cleanup();});
  const peer='d'.repeat(64);
  await catalog.setLink(owner,peer,'proximity','Other phone',{session:'reconnected'});
  const offer={relayRead:true,relayWrite:true,relayOwn:false,blobRead:false,blobWrite:false,blobOwn:false};
  await catalog.receiveChannels(owner,peer,'reconnected',[{wireKey:wire,offer}]);
  const h=harness(async()=>assert.fail('Private publication contacted the public resolver'));
  const bound:string[]=[];
  h.native.bindNeighborDestination=async(captured,address,active)=>{
    active();assert.equal(captured,registration);
    const route=await catalog.resolve({...captured,assertActive:active},address);
    assert.deepEqual(route.peers.map(p=>p.peerKey),[peer]);bound.push(address);active();return route.conversationName;
  };
  const options={relays:[room.address],toOutbox:false,toInboxes:[]};
  h.native.issue('resume',options,registration);
  await settled(h,'resume');
  assert.equal(h.service.getSnapshot().current?.conversation,undefined);
  assert.deepEqual(bound,[room.address]);assert.deepEqual(h.discoveries,[]);
  assert.equal(h.service.getSnapshot().current?.outbox?.destinations[0]?.relay,room.address);
  h.service.close('resume');
  const named=await catalog.create(owner,{name:'Private workshop',autoAccept:false});
  h.native.bindNeighborDestination=async(reg,address,active)=>(await catalog.resolve({...reg,assertActive:active},address)).conversationName;
  h.native.issue('resume',{...options,relays:[named.address]},registration);
  assert.equal((await settled(h,'resume'))?.conversation,'Private workshop');
  h.service.close('resume');
  const other={...registration,appId:'different',sessionId:'foreign',generation:'foreign',instanceId:'foreign'};
  h.native.bindNeighborDestination=async(reg,address,active)=>{await catalog.resolve({...reg,assertActive:active},address);};
  const lease=h.native.issue('foreign',options,other);
  h.service.enqueue('foreign',[]);h.service.focus('foreign');
  for(let i=0;i<25 && h.native.isLive(lease);i++)await new Promise(resolve=>setTimeout(resolve,5));
  assert.equal(h.native.isLive(lease),false);assert.equal(h.service.getSnapshot().current,null);assert.equal(h.signs(),0);assert.deepEqual(h.discoveries,[]);
});

test('standard published Outbox journals reviewed sends without adding wire fields', async t => {
  const sqlite = new DiskSQLite();
  t.after(() => sqlite.cleanup());
  const store = await openDeliveryStore(sqlite,'android');
  const delivery = createDurableDelivery(store,{
    current:()=>({user,epoch:1,vaultId:'vault',vaultRevision:1,assertActive(){}}),
    async grant(){return {grantRevision:0};},
  },async()=>assert.fail('No retry was scheduled for this foreground-disabled test'),randomUUID);
  const h = harness(undefined,delivery);
  const registration: NativeRegistration = {...origin('one'),fixture:'published',domains:['outbox']};
  try {
    h.native.primary = 'unknown';
    h.native.issue('one',undefined,registration);
    const legacy = await settled(h);
    assert.ok(legacy);
    assert.equal(legacy.durableDelivery,undefined);
    await h.service.approve(legacy.id);
    assert.deepEqual(await store.forAccount(user,()=>{}),[]);

    h.native.issue('one',undefined,{...registration,dataAccessProfile:REVIEWED_DATA_ACCESS});
    const current = await settled(h);
    assert.ok(current);
    assert.equal(current.durableDelivery,true);
    assert.deepEqual(await store.forAccount(user,()=>{}),[]);
    const send = h.native.publishOutbox.bind(h.native);
    h.native.publishOutbox = async (lease, group, event, relays) => {
      const rows = await store.forAccount(user,()=>{});
      assert.equal(rows.length,1);
      assert.deepEqual(rows[0]?.event,event);
      assert.deepEqual(rows[0]?.destinations,relays);
      return send(lease,group,event,relays);
    };
    await h.service.approve(current.id);
    const record = (await store.forAccount(user,()=>{}))[0]!;
    assert.deepEqual(record.outcomes,{'wss://own.nostr.net/':'accepted','wss://inbox.nostr.net/':'unknown'});
    assert.deepEqual(JSON.parse(h.native.responses.at(-1)!),{
      type:'outbox.publish.result',id:'one',ok:false,relays:{'wss://own.nostr.net/':true},
      eventId:record.event.id,error:'publication result unknown',
    });
    assert.equal(h.signs(),2);

    h.native.issue('one',undefined,{...registration,dataAccessProfile:REVIEWED_DATA_ACCESS});
    const next = await settled(h);
    assert.ok(next);
    sqlite.faults.push({prefix:'COMMIT',mode:'before'});
    await assert.rejects(h.service.approve(next.id),/delivery could not be saved/);
    assert.equal(h.native.sent.length,2);
    assert.deepEqual(await store.forAccount(user,()=>{}),[record]);
  } finally {await delivery.close();}
});

test('session-approved private sends return an ID and ACK without a reusable event, once retains its ordinary receipt',async()=>{
  for (const mode of ['once','session','revoked','during','downgrade'] as const) {
    const address = 'neighborhood://' + 'c'.repeat(64);
    const registration: NativeRegistration = {...origin('private'),fixture:'published',domains:['outbox','neighbor']};
    const h = harness();
    h.native.bindNeighborDestination = async () => {};
    const lease = h.native.issue('private',{relays:[address],toOutbox:false},registration,{...template,tags:[['t','game-v1']]});
    h.native.nearbySigningDisposition = token => {
      assert.equal(token,lease);
      if (mode === 'once' || mode === 'revoked') return mode;
      if (h.native.sent.length && mode !== 'session') return mode === 'during' ? 'revoked' : 'once';
      return 'session';
    };
    const item = await settled(h,'private');
    assert.ok(item);
    if (mode === 'revoked') {
      await assert.rejects(h.service.approve(item.id),/APPROVAL_DENIED/);
      assert.equal(h.native.sent.length,0);
    } else if (mode === 'during' || mode === 'downgrade') {
      await assert.rejects(h.service.approve(item.id),PublicationUncertainError);
      assert.deepEqual(JSON.parse(h.native.responses[0]!),{type:'outbox.publish.result',id:'private',ok:false,error:'publication result unknown'});
    } else {
      const rows = await h.service.approve(item.id);
      const receipt = h.service.outboxReceipt(rows)!;
      assert.deepEqual(JSON.parse(h.native.responses[0]!),{type:'outbox.publish.result',id:'private',ok:true,
        eventId:receipt.primary.event.id,relays:{[address]:true},...(mode==='once'?{event:receipt.primary.event}:{})});
    }
    assert.deepEqual(h.discoveries,[]);
  }
});
