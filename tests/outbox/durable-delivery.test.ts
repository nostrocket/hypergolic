import assert from 'node:assert/strict';
import test from 'node:test';
import {finalizeEvent,getPublicKey} from 'nostr-tools/pure';
import {DiskSQLite} from '../storage/harness.ts';
import {captureEventSnapshot} from '../../src/security/event-snapshot.ts';
import {validateSignedEvent} from '../../src/security/signed-event.ts';
import {createDurableDelivery, type DeliveryAuthority, type RedeliverySender} from '../../src/outbox/durable-delivery.ts';
import {openDeliveryStore, OUTBOX_DELIVERY_DATABASE} from '../../src/outbox/delivery-store.ts';
import {parseOutboxPublish} from '../../src/outbox/publication-contract.ts';
import type {OutboxPublicationPlan} from '../../src/outbox/publication-plan.ts';

const secret = new Uint8Array(32).fill(37), user = getPublicKey(secret);
const owner = {user,publisher:'a'.repeat(64),appId:'napplet',version:'b'.repeat(64)};
const event = {kind:1,created_at:Math.floor(Date.now()/1000),content:'Exact reply',tags:[['e','c'.repeat(64)]]};
const signed = JSON.parse(JSON.stringify(finalizeEvent({...event,tags:event.tags.map(tag=>[...tag])},secret)));
const own = 'wss://own.nostr.net/', inbox = 'wss://inbox.nostr.net/';
const request = parseOutboxPublish({type:'outbox.publish',id:'one',event,options:{toInboxes:['d'.repeat(64)]}},user);
const snapshot = captureEventSnapshot(event,user,[own,inbox]);
const plan: OutboxPublicationPlan = {requestId:'one',event:snapshot,ownSource:'nip65',ancillary:null,requiredInboxes:[inbox],
  destinations:[{relay:own,sources:[{kind:'own'}]},{relay:inbox,sources:[{kind:'inbox'}]}]};
const verified = validateSignedEvent(snapshot,signed);
const authorized = () => {};
const effect = () => ({assertActive:authorized,signal:new AbortController().signal});
const outcome = (relay:string,status:'accepted'|'rejected'|'unknown') => ({relay,eventId:verified.id,status,reason:''});

async function setup(t: {after(fn:()=>void):void}, retry: RedeliverySender, fixedId?: string) {
  const sqlite = new DiskSQLite();
  t.after(() => sqlite.cleanup());
  const clock = {now:Date.now()};
  const selected = {revision:1,grant:0 as number | null,user};
  const authority: DeliveryAuthority = {
    current:() => ({user:selected.user,epoch:1,vaultId:'fixture-vault',vaultRevision:selected.revision,assertActive:authorized}),
    async grant() {return selected.grant === null ? null : {grantRevision:selected.grant};},
  };
  let ids = 0;
  const newId = () => fixedId ?? 'internal-journal-' + ++ids;
  const open = async () => createDurableDelivery(await openDeliveryStore(sqlite,'android'),authority,retry,newId,() => clock.now);
  async function rows() {
    const store = await openDeliveryStore(sqlite,'android');
    try {return await store.forAccount(user,authorized);}
    finally {await store.close();}
  }
  return {sqlite, clock, selected, rows, open, delivery:await open()};
}
async function observed(rows: Awaited<ReturnType<typeof setup>>['rows'], matches: (row: Awaited<ReturnType<typeof rows>>[number]) => boolean) {
  for (let round=0;round<60;round++) {
    const row = (await rows()).find(matches);
    if (row) return row;
    await new Promise(resolve => setTimeout(resolve,2));
  }
  return assert.fail('Expected the corresponding internal journal row');
}

test('cold retry keeps approved signed bytes, sends only the unconfirmed inbox, and stores the outcome internally', async t => {
  const resent: Array<[string,readonly string[]]> = [];
  const h = await setup(t,async (record,relays) => {
    resent.push([JSON.stringify(record.event),relays]);
    return relays.map(relay => outcome(relay,'accepted'));
  });
  const started = await h.delivery.reserve(request,owner,authorized,()=>{});
  const persisted = await started.persist(plan,verified,effect());
  assert.equal((await h.rows())[0]?.owner.deliveryId,'internal-journal-1');
  await h.delivery.recordInitial(persisted,[outcome(own,'accepted'),outcome(inbox,'unknown')]);
  started.release();
  assert.equal(await h.delivery.confirmed(owner, verified.id, [inbox], authorized), false);
  await h.delivery.close();
  h.clock.now += 31_000;
  const cold = await h.open();
  try {
    cold.setForeground(true);
    const result = await observed(h.rows, row => row.next === null);
    assert.equal(result.event.id,verified.id);
    assert.deepEqual(result.outcomes,{[own]:'accepted',[inbox]:'accepted'});
    assert.equal(await cold.confirmed(owner, verified.id, [inbox], authorized), true);
    assert.equal(await cold.confirmed(owner, verified.id, [inbox.slice(0,-1)], authorized), true);
    assert.equal(await cold.confirmed(owner, verified.id, [own], authorized), false);
    assert.equal(await cold.confirmed(owner, verified.id, [own,inbox], authorized), false);
    assert.equal(await cold.confirmed(owner, '0'.repeat(64), [inbox], authorized), null);
    for (const change of [{appId:'other'}, {version:'c'.repeat(64)}, {publisher:'d'.repeat(64)}, {user:'e'.repeat(64)}]) {
      assert.equal(await cold.confirmed({...owner,...change}, verified.id, [inbox], authorized), 'user' in change ? false : null);
    }
    h.selected.revision++;
    assert.equal(await cold.confirmed(owner, verified.id, [inbox], authorized), false);
    h.selected.revision--;
    h.selected.grant = 1;
    assert.equal(await cold.confirmed(owner, verified.id, [inbox], authorized), false);
    h.selected.grant = null;
    assert.equal(await cold.confirmed(owner, verified.id, [inbox], authorized), false);
    assert.deepEqual(resent,[[JSON.stringify(verified),[inbox]]]);
  } finally {await cold.close();}
});

test('a generated journal ID collision cannot overwrite the original signed record', async t => {
  const h = await setup(t,async()=>assert.fail('A reserve must never dispatch'), 'internal-journal-fixed');
  try {
    const started = await h.delivery.reserve(request,owner,authorized,()=>{});
    await assert.rejects(h.delivery.reserve(request,owner,authorized,()=>{}),/delivery unavailable/);
    const record = await started.persist(plan,verified,effect());
    started.release();
    await assert.rejects(h.delivery.reserve({...request,event:{...request.event,content:'Edited'}},owner,authorized,()=>{}),/delivery unavailable/);
    assert.deepEqual(await h.rows(),[record]);
  } finally {await h.delivery.close();}
});

test('a rejected required inbox cannot be replaced with another destination or retried', async t => {
  const h = await setup(t,async()=>assert.fail('A definitive rejection is terminal'));
  const started = await h.delivery.reserve(request,owner,authorized,()=>{});
  const persisted = await started.persist(plan,verified,effect());
  await h.delivery.recordInitial(persisted,[outcome(own,'accepted'),outcome(inbox,'rejected')]);
  started.release();
  const row = (await h.rows())[0];
  assert.equal(row?.next,null);
  assert.equal(row?.outcomes[inbox],'rejected');
  assert.equal(await h.delivery.confirmed(owner,verified.id,[inbox], authorized),false);
  await h.delivery.close();
});

test('revocation fences pending deliveries before permission can be granted again', async t => {
  const h = await setup(t,async()=>assert.fail('A revoked grant cannot retry'));
  const started = await h.delivery.reserve(request,owner,authorized,()=>{});
  await started.persist(plan,verified,effect());
  started.release();
  await h.delivery.grantChanging(owner,true);
  await h.delivery.grantChanging(owner,false);
  assert.equal((await h.rows())[0]?.cancelled,true);
  await h.delivery.close();
  h.clock.now += 31_000;
  const cold = await h.open();
  try {
    cold.setForeground(true);
    await observed(h.rows, row => row.cancelled && row.next === null);
  } finally {await cold.close();}
});

test('grant changes cancel every pending app version atomically and leave unrelated deliveries intact', async t => {
  const h = await setup(t,async()=>assert.fail('A grant change cannot dispatch'));
  const otherOwner = {...owner,appId:'another-napplet'};
  const scopes = [owner, {...owner,version:'f'.repeat(64)}, otherOwner];
  try {
    for (const scope of scopes) {
      const row = await h.delivery.reserve(request,scope,authorized,()=>{});
      await row.persist(plan,verified,effect());
      row.release();
    }
    const status = async () => (await h.rows()).sort((a,b) => a.owner.deliveryId.localeCompare(b.owner.deliveryId));
    h.sqlite.faults.push({prefix:'UPDATE deliveries',mode:'after'});
    await assert.rejects(h.delivery.grantChanging(owner,true));
    await h.delivery.grantChanging(owner,false);
    assert.deepEqual((await status()).map(row=>row.cancelled), [false,false,false]);
    await h.delivery.grantChanging(owner,true);
    await h.delivery.grantChanging(owner,false);
    assert.deepEqual((await status()).map(row=>row.cancelled), [true,true,false]);
    assert.deepEqual((await status()).map(row=>row.event.id), Array(3).fill(verified.id));
  } finally {await h.delivery.close();}
});

test('a grant change revokes an unsigned reservation before the journal can save it', async t => {
  const h = await setup(t,async()=>assert.fail('Revocation leaves no dispatch path'));
  let cancelled = 0;
  const active = () => {if (cancelled) throw Error('cancelled');};
  const started = await h.delivery.reserve(request,owner,active,()=>{cancelled++;});
  await h.delivery.grantChanging(owner,true);
  await h.delivery.grantChanging(owner,false);
  assert.equal(cancelled,1);
  await assert.rejects(started.persist(plan,verified,{...effect(),assertActive:active}),/cancelled/);
  started.release();
  assert.deepEqual(await h.rows(),[]);
  await h.delivery.close();
});

test('a journal commit failure provides no initial send permission', async t => {
  const h = await setup(t,async()=>assert.fail('Failed durable storage cannot start delivery'));
  const started = await h.delivery.reserve(request,owner,authorized,()=>{});
  h.sqlite.faults.push({prefix:'COMMIT',mode:'before'});
  await assert.rejects(started.persist(plan,verified,effect()));
  started.release();
  assert.equal(h.sqlite.raw(OUTBOX_DELIVERY_DATABASE).prepare('SELECT count(*) AS n FROM deliveries').get()!.n,0);
  await h.delivery.close();
});

test('a full journal reclaims a completed row and keeps rows awaiting retry', async t => {
  const h = await setup(t,async()=>assert.fail('Recovery is not running'));
  try {
    const pending = await h.delivery.reserve(request,owner,authorized,()=>{});
    const saved = await pending.persist(plan,verified,effect());
    pending.release();
    const db = h.sqlite.raw(OUTBOX_DELIVERY_DATABASE);
    const insert = db.prepare('INSERT INTO deliveries (user, publisher, app, delivery, payload) VALUES (?, ?, ?, ?, ?)');
    for (let i=0;i<127;i++) {
      const deliveryId = 'terminal-journal-' + i;
      const terminal = {...saved,owner:{...saved.owner,deliveryId},created:saved.created-127+i,next:null,outcomes:{[own]:'accepted',[inbox]:'accepted'}};
      insert.run(owner.user,owner.publisher,owner.appId,deliveryId,JSON.stringify(terminal));
    }
    const added = await h.delivery.reserve(request,owner,authorized,()=>{});
    const newRecord = await added.persist(plan,verified,effect());
    added.release();
    const rows = await h.rows();
    assert.equal(rows.length,128);
    assert.deepEqual(rows.filter(row=>row.next!==null),[saved,newRecord]);
    assert.equal(rows.some(row=>row.owner.deliveryId==='terminal-journal-0'),false);
  } finally {await h.delivery.close();}
});

test('delivery reads cannot conflate two reviews of the same signed event', async t => {
  const h = await setup(t,async()=>assert.fail('read-only lookup never sends'));
  try {
    for (const requiredInboxes of [[inbox], []]) {
      const started = await h.delivery.reserve(request, owner, authorized, ()=>{});
      const row = await started.persist({...plan,requiredInboxes},verified,effect());
      await h.delivery.recordInitial(row,[outcome(own,'accepted'),outcome(inbox,'accepted')]);
      started.release();
      assert.equal(await h.delivery.confirmed(owner,verified.id,[inbox], authorized),!!requiredInboxes.length);
    }
  } finally {await h.delivery.close();}
});
