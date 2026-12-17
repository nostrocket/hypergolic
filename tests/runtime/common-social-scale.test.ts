import test from 'node:test';
import assert from 'node:assert/strict';
import {finalizeEvent,getPublicKey,verifyEvent,type NostrEvent} from 'nostr-tools/pure';
import {npubEncode} from 'nostr-tools/nip19';
import {createCommonSocialPlanner} from '../../src/common/social-plan.ts';
import {createNativeRelayQuery} from '../../src/network/native-relay-query.ts';
import {parseQueryFilters,verifyQueryEvent} from '../../src/network/relay-query-contract.ts';
import {createOutboxPublicationPlanner} from '../../src/outbox/publication-plan.ts';
import {parseOutboxPublish} from '../../src/outbox/publication-contract.ts';
import {parseOutboxRelayList} from '../../src/outbox/relay-list.ts';
import {FOLLOW_EVENT_BYTES, FOLLOW_FRAME_BYTES, FOLLOW_TAGS} from '../../src/common/follow-bounds.ts';

const key=new Uint8Array(32).fill(2),user=getPublicKey(key),other='3'.repeat(64),relay='wss://relay.example.org/';
const registration={sessionId:'session',generation:'generation',epoch:1,user,publisher:'4'.repeat(64),appId:'test',version:'5'.repeat(64),instanceId:'instance',fixture:'published',domains:['common','identity','outbox'],commonProfile:'social-v1' as const};
const pubkey=(i:number)=>i.toString(16).padStart(64,'0');
const enriched=(n:number)=>Array.from({length:n},(_,i)=>['p',pubkey(i),'wss://relay.example.org/','Petname '+i]);
const clean=(event:NostrEvent):NostrEvent=>JSON.parse(JSON.stringify(event));
const sign=(tags:string[][],created_at=1,content='original content')=>clean(finalizeEvent({kind:3,tags,created_at,content},key));
const active=()=>{},signal=new AbortController().signal;
const filters=parseQueryFilters([{kinds:[3],authors:[user]}]);
function harness(initial:NostrEvent){
  let basis=initial,alternate:NostrEvent|null=null,clock=100,next=0;
  const own=clean(finalizeEvent({kind:10002,created_at:1,content:'',tags:[['r',relay,'write']]},key));
  const publication=createOutboxPublicationPlanner({async resolve(){return {list:parseOutboxRelayList(own,user),source:'nip65',incomplete:false};}},
    ()=>({networkRelays:[relay],lookupRelays:[relay]}));
  const query=createNativeRelayQuery({
    newInstanceId:()=>`00000000-0000-4000-8000-${String(++next).padStart(12,'0')}`,
    cancelPublishedRelay(){},
    async queryPublishedRelay(_id,url,wire,sub){
      assert.match(sub,/^follow_[0-9a-f]{32}$/);
      assert.deepEqual(JSON.parse(wire),['REQ',sub,{kinds:[3],authors:[user],limit:1}]);
      const event=alternate && new URL(url).hostname==='backup.example.org' ? alternate : basis;
      return [JSON.stringify(['EVENT',sub,event]),JSON.stringify(['EOSE',sub])];
    },
  },()=>alternate ? [relay,'wss://backup.example.org/'] : [relay]);
  const planner=createCommonSocialPlanner({
    async signer(){return true;},
    query:(input,r,s,a)=>query.queryDetailed(input,s,a,{followOwner:r.user}),
    publication:(event,id,r,s,a)=>publication.plan({type:'outbox.publish',id,event,options:{toOutbox:true}},r.user,s,a,'common-follow'),
  },()=>++clock*1000);
  const prepare=(type:string,keys:string[])=>planner.plan({type,id:'intent',pubkeys:keys.map(k=>npubEncode(k))},registration,signal,active);
  return {
    setAlternate(event:NostrEvent){alternate=event;},
    setBasis(event:NostrEvent){basis=event;},
    read:()=>query.queryDetailed(filters,signal,active,{followOwner:user}),
    prepare,release:planner.release,
    async change(type:string,...keys:string[]){
      const plan=await prepare(type,keys);
      try {
        assert.equal(plan.basis?.id,basis.id);
        assert(verifyEvent(clean(basis)));
        await planner.revalidate(plan,signal,active);
        assert(plan.publication);
        const event=plan.publication.event.event;
        const signed=sign(event.tags.map(t=>[...t]),event.created_at,event.content);
        assert.equal(signed.id,plan.publication.event.hash);
        assert(verifyEvent(clean(signed)));
        assert(Buffer.byteLength(JSON.stringify(['EVENT',signed]))<=FOLLOW_FRAME_BYTES);
        basis=signed;
        const readback=await query.queryDetailed(filters,signal,active,{followOwner:user});
        assert.equal(readback.incomplete,false);
        assert.deepEqual(readback.events.map(row=>row.event),[signed]);
        return signed;
      } finally {planner.release(plan);}
    },
  };
}
test('5,000 enriched follows survive signed add, undo, removal, concurrent additions and selective restore',async()=>{
  const tags=[['t','keep'],...enriched(5000),['x','雪']];
  const initial=sign(tags),h=harness(initial);
  assert(Buffer.byteLength(JSON.stringify(initial))>512*1024);
  const added=await h.change('common.follow',other);
  assert.deepEqual(added.tags,[...tags,['p',other]]);
  const undo=await h.change('common.unfollow',other);
  assert.deepEqual(undo.tags,tags);
  const removed=await h.change('common.unfollow',pubkey(3),pubkey(4));
  const retained=tags.filter(t=>t[1]!==pubkey(3)&&t[1]!==pubkey(4));
  assert.deepEqual(removed.tags,retained);
  const newer=[...retained,['p',other,relay,'Newer name']];
  h.setBasis(sign(newer,removed.created_at+1,'a newer edit'));
  const restored=await h.change('common.follow',pubkey(4));
  assert.deepEqual(restored.tags,[...newer,['p',pubkey(4)]]);
  assert.equal(restored.content,'a newer edit');
});
test('10,000 enriched entries remain readable without widening ordinary or guest writes',async()=>{
  const full=sign(enriched(10000)),h=harness(full);
  assert(Buffer.byteLength(JSON.stringify(full))>FOLLOW_FRAME_BYTES);
  assert.equal((await h.read()).events[0]?.event.id,full.id);
  await assert.rejects(h.prepare('common.follow',[other]),/follow-list-too-large/);
  assert.throws(()=>verifyQueryEvent(full,filters));
  assert.throws(()=>verifyQueryEvent(full,filters,'stored',other));
  assert.throws(()=>verifyQueryEvent(full,filters,'live',user));
  for(const filter of [{kinds:[3,1],authors:[user]},{kinds:[3],authors:[user,other]},{kinds:[3],authors:[user],since:0}]){
    assert.throws(()=>verifyQueryEvent(full,parseQueryFilters([filter]),'stored',user));
  }
  const input={type:'outbox.publish',id:'guest',event:{kind:3,content:'',tags:enriched(5000),created_at:1},options:{toOutbox:true}};
  assert.throws(()=>parseOutboxPublish(input,user),/publication frame too large/);
  assert.throws(()=>verifyQueryEvent(sign([['t','x'.repeat(FOLLOW_EVENT_BYTES)]]),filters,'stored',user));
  assert.throws(()=>verifyQueryEvent(sign(Array.from({length:FOLLOW_TAGS+1},()=>['t'])),filters,'stored',user));
});
test('different latest versions cannot supply a mutation basis even when only one read winner is retained',async()=>{
  const h=harness(sign([['p',other]],5));
  h.setAlternate(sign([['p',pubkey(5)]],5));
  const result=await h.read();
  assert.equal(result.events.length,1);
  assert.equal(result.followConflict,true);
  await assert.rejects(h.prepare('common.follow',[pubkey(6)]),/follow-list-changed/);
  h.setAlternate(sign([['p',pubkey(5)]],6));
  const plan=await h.prepare('common.follow',[pubkey(6)]);
  assert.equal(plan.basis?.created_at,6);
  h.release(plan);
  h.setAlternate(sign([['p','bad key']],7));
  await assert.rejects(h.prepare('common.follow',[pubkey(6)]),/follow-list-changed/);
});
test('a denied second batch leaves only the 16 approved updates in a 20-person selection',async()=>{
  const h=harness(sign([['p',other]])),keys=Array.from({length:24},(_,i)=>pubkey(i));
  await assert.rejects(h.prepare('common.follow',keys));
  const first=await h.change('common.follow',...keys.slice(0,16));
  const preview=await h.prepare('common.follow',keys.slice(16,20));
  assert.equal(preview.publication?.event.event.tags.length,21);
  h.release(preview);
  assert.deepEqual((await h.read()).events[0]?.event.tags,first.tags);
  assert.deepEqual(first.tags,[other,...keys.slice(0,16)].map(k=>['p',k]));
});
