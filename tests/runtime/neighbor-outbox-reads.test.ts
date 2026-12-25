import test, {type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {createHash, randomBytes} from 'node:crypto';
import {finalizeEvent, type NostrEvent} from 'nostr-tools/pure';
import {setImmediate as tick} from 'node:timers/promises';
import {createContentRequests} from '../../src/neighbor/peer-content-rpc.ts';
import {DiskSQLite, registration} from '../storage/harness.ts';
import {createNeighborCatalog} from '../../src/neighbor/catalog.ts';
import {openCatalogStorage} from '../../src/neighbor/catalog-storage.ts';
import {NeighborOutboxReads} from '../../src/neighbor/outbox-reads.ts';
import {parseOutboxQuery} from '../../src/outbox/query-contract.ts';

const sha = (v:string|Uint8Array) => createHash('sha256').update(v).digest('hex');
const random = () => randomBytes(32).toString('hex');
const event = (n:number):NostrEvent => JSON.parse(JSON.stringify(finalizeEvent(
  {kind:1,created_at:n,content:'private ' + n,tags:[]},new Uint8Array(32).fill(1))));
async function setup(t: TestContext, remote: ConstructorParameters<typeof NeighborOutboxReads>[0]) {
  const disk = new DiskSQLite();
  const catalog = createNeighborCatalog(await openCatalogStorage(disk,'ios',random),async v => sha(v),random,[],async v => sha(v));
  const scope = registration({user:'a'.repeat(64)}), reads = new NeighborOutboxReads(remote);
  t.after(async () => { reads.close(); await catalog.close(); disk.cleanup(); });
  const peer = 'b'.repeat(64), session = 'one';
  await catalog.setLink(scope,peer,'proximity','Other phone',{session});
  const [room] = await catalog.list(scope), route = await catalog.resolve(scope,room.address);
  const [other] = await catalog.peers(scope,room.id);
  const read = (payload:object) => reads.dispatch(catalog,scope,{type:'neighbor.outboxRead',payload},scope.assertActive);
  const query = (relays:string[],filters:object = {}) => ({type:'outbox.query',id:'query',filters,options:{relays}});
  return {catalog,scope,reads,peer,session,room,route,other,read,query};
}

test('private Outbox resolves, merges, and deduplicates only addressed signed content; mixed reads never dial',async t => {
  const own = event(1), remote = event(2);
  const calls: string[] = [];
  const x = await setup(t,async (_catalog,_scope,_peer,wire,mode,filters) => {
    calls.push(wire + '/' + mode);
    if ('ids' in filters[0]) return [remote];
    return [remote,own];
  });
  await x.catalog.content.putEvent(x.scope,x.route,own);
  assert.deepEqual(await x.read(x.query([x.room.address])),{events:[{event:remote},{event:own}]});
  assert.deepEqual(calls,['nearby/neighborhood']);
  assert.deepEqual(await x.read({type:'outbox.getEvent',id:'get',eventId:remote.id,options:{relays:[x.other.address]}}),{result:{event:remote}});
  assert.deepEqual(calls,['nearby/neighborhood','nearby/peer']);
  await assert.rejects(x.read(x.query([x.room.address,'wss://example.org'])));
  await assert.rejects(x.read(x.query([x.room.address,'neighborhood://'+'0'.repeat(64)])));
  assert.equal(calls.length,2);
  assert.throws(() => parseOutboxQuery(x.query([x.room.address])));
  assert.deepEqual(parseOutboxQuery(x.query(['wss://relay.damus.io'])).options.relays,['wss://relay.damus.io']);
  await x.catalog.retireLink(x.scope.user,x.peer,x.session);
  assert.deepEqual(await x.read(x.query([x.room.address])),{events:[{event:own}]});
  assert.equal(calls.length,2);
});

test('reads recheck current routes and mute after peer reply; subscriptions recheck before delivery and close immediately',async t => {
  const signed = event(10);
  let finish!: (rows:NostrEvent[]) => void, dialed!: () => void;
  const started = new Promise<void>(resolve => {dialed = resolve;});
  const x = await setup(t,async () => {dialed(); return new Promise<NostrEvent[]>(resolve => {finish = resolve;});});
  const reading = x.read(x.query([x.room.address]));
  await started;
  await x.catalog.mute(x.scope,x.room.id,signed.pubkey,true);
  finish([signed]);
  assert.deepEqual(await reading,{events:[]});
  const send = (op:string,payload?:object) => x.reads.dispatch(x.catalog,x.scope,
    {type:'neighbor.outbox'+op,token:'session',payload},x.scope.assertActive);
  const subscription = {type:'outbox.subscribe',id:'s',subId:'subscription',filters:[{limit:0}],options:{relays:[x.room.address]}};
  assert.deepEqual(await send('Start',subscription),{events:[]});
  x.reads.observe(x.route,signed);
  assert.deepEqual(await send('Poll'),{events:[]});
  await x.catalog.mute(x.scope,x.room.id,signed.pubkey,false);
  x.reads.observe({...x.route,peerKey:x.peer},signed);
  assert.deepEqual(await send('Poll'),{events:[]});
  x.reads.observe(x.route,signed); x.reads.observe(x.route,signed);
  assert.deepEqual(await send('Poll'),{events:[signed]});
  await send('Close');
  assert.deepEqual(await send('Poll'),{error:'revoked'});
});

test('Relay subscriptions include offered history, deduplicate live arrivals, and pull a reconnected session once',async t=>{
  const first=event(1),second=event(2),dialed:string[]=[];
  const x=await setup(t,async (_catalog,_scope,peer)=>{dialed.push(peer.session);return peer.session==='one'?[first]:[first,second];});
  const active=x.scope.assertActive;
  const start=await x.reads.subscribe(x.catalog,x.scope,'relay',[{kinds:[1],limit:50}],[x.room.address],50,active);
  assert.deepEqual(start.events,[first]);
  x.reads.observe(x.route,first);
  const poll=()=>x.reads.poll(x.catalog,x.scope,'relay',active);
  assert.deepEqual((await poll()).events,[]);
  await x.catalog.retireLink(x.scope.user,x.peer,x.session);
  await x.catalog.setLink(x.scope,x.peer,'proximity','Other phone',{session:'two'});
  const messages=[...(await poll()).events];
  for (let i=0;!messages.length && i<5;i++) messages.push(...(await poll()).events);
  assert.deepEqual(messages,[second]);assert.deepEqual(dialed,['one','two']);
  x.reads.observe(x.route,second);assert.deepEqual((await poll()).events,[]);
  x.reads.stop('relay');await assert.rejects(poll());
});

test('losing the peer or muting the author while a private subscription opens suppresses its reply',async t=>{
  let reply!:(events:NostrEvent[])=>void, began!:()=>void;
  const waiting=new Promise<void>(resolve=>{began=resolve;});
  const x=await setup(t,()=>{began();return new Promise<NostrEvent[]>(resolve=>{reply=resolve;});});
  assert.ok(x.other.address);
  const item=event(7);
  const result=x.reads.subscribe(x.catalog,x.scope,'relay',[{kinds:[1],limit:50}],[x.other.address],50,x.scope.assertActive);
  await waiting;await x.catalog.mute(x.scope,x.room.id,item.pubkey,true);
  await x.catalog.retireLink(x.scope.user,x.peer,x.session);
  reply([item]);
  assert.deepEqual(await result,{error:'revoked',events:[]});
});

test('Outbox query reports revocation only after the calling napplet’s address was resolved',async t=>{
  let finish!:(events:NostrEvent[])=>void, dialed!:()=>void;
  const started=new Promise<void>(resolve=>{dialed=resolve;});
  const x=await setup(t,()=>{dialed();return new Promise<NostrEvent[]>(resolve=>{finish=resolve;});});
  await assert.rejects(x.read(x.query(['neighborhood://'+'0'.repeat(64)])),/not found/);
  const pending=x.read(x.query([x.room.address]));
  await started;await x.catalog.leave(x.scope,x.room.id);finish([event(9)]);
  assert.deepEqual(await pending,{error:'revoked'});
});

test('a preview, room subscription and matching query fit two peer transfers without dropping live events',async t=>{
  const rpc = createContentRequests(async()=>{},()=>randomBytes(16).toString('hex'));
  const gate = Promise.withResolvers<void>(), history = event(10), live = event(11);
  const pulls:string[] = [];
  const x = await setup(t,(_catalog,owner,peer,_wire,mode)=>{
    pulls.push(mode);
    return rpc.transfer({...peer,owner,ephemeral:false},async()=>{
      await gate.promise;
      owner.assertActive();
      return mode==='peer'?[]:[history];
    });
  });
  const filters=[{kinds:[1],limit:60}];
  const payload={type:'outbox.subscribe',id:'s',subId:'room',filters,options:{relays:[x.room.address],limit:60}};
  const start=x.reads.dispatch(x.catalog,x.scope,{type:'neighbor.outboxStart',token:'open',payload},x.scope.assertActive);
  assert.ok(x.other.address);
  const preview=x.read(x.query([x.other.address],filters));
  await tick();
  const reading=x.read(x.query([x.room.address],filters));
  await tick();
  gate.resolve();
  assert.deepEqual(await preview,{events:[]});
  assert.deepEqual(await start,{events:[history]});
  assert.deepEqual(await reading,{events:[{event:history}]});
  assert.deepEqual(pulls.sort(),['neighborhood','peer']);
  x.reads.observe(x.route,live);
  assert.deepEqual(await x.reads.poll(x.catalog,x.scope,'open',x.scope.assertActive),{events:[live]});
  await x.read(x.query([x.room.address],filters));
  assert.equal(pulls.length,3,'no history cache after settlement');
});

test('closing a subscription preserves an overlapping query, and revoked readers cannot keep a pull alive',async t=>{
  const gate=Promise.withResolvers<void>(), signed=event(8);
  let pulls=0;
  const x=await setup(t,async(_catalog,owner)=>{
    pulls++;
    await gate.promise;
    owner.assertActive();
    return [signed];
  });
  const filters=[{kinds:[1],limit:15}];
  const subscription=x.reads.subscribe(x.catalog,x.scope,'one',filters,[x.room.address],15,x.scope.assertActive);
  await tick();
  const reading=x.read(x.query([x.room.address],filters));
  await tick();
  x.reads.stop('one');
  const cancelled=assert.rejects(subscription,/denied/);
  gate.resolve();
  await cancelled;
  assert.deepEqual(await reading,{events:[{event:signed}]});
  assert.equal(pulls,1);
});

test('history does not reuse a timed-out pull or a different filter, even if its reply arrives late',async t=>{
  const stale=Promise.withResolvers<NostrEvent[]>(), current=Promise.withResolvers<NostrEvent[]>();
  const signed=event(2);
  let pulls=0;
  const x=await setup(t,()=>++pulls===1?stale.promise:current.promise);
  const q=x.query([x.room.address]);
  assert.deepEqual(await x.read({...q,options:{...q.options,timeoutMs:15}}),{events:[],incomplete:true});
  const reading=x.read(q);
  await tick();
  stale.resolve([event(1)]);
  const different=x.read(x.query([x.room.address],{kinds:[1]}));
  await tick();
  current.resolve([signed]);
  assert.deepEqual(await reading,{events:[{event:signed}]});
  assert.deepEqual(await different,{events:[{event:signed}]});
  assert.equal(pulls,3);
});
