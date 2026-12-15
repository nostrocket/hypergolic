import assert from 'node:assert/strict';
import {test, type TestContext} from 'node:test';
import {createHash} from 'node:crypto';
import {finalizeEvent} from 'nostr-tools/pure';
import {naddrEncode} from 'nostr-tools/nip19';
import {lookupAttempt, type LookupMetrics} from '../../src/napplets/lookup-measurement.ts';
import {nativeRelayReads} from '../../src/network/relay-read-queue.ts';
import {createPinUpdates} from '../../src/napplets/pin-updates.ts';
import {PublishedDuplicateCardsError, type PublishedSessionDependencies} from '../../src/napplets/published-session.ts';
import {rootAppKey, snapshotAppKey} from '../../src/napplets/published-identity.ts';
import {eligiblePins, retryUpdate} from '../../src/napplets/update-check.ts';
import {DAY} from '../../src/napplets/update-history.ts';
import {verifyArtifact, verifyManifest} from '../../src/napplets/verified-artifact.ts';
import {createRuntimeOwner} from '../../src/runtime/runtime-owner.ts';
import {pinNapplet,unpinNapplet} from '../../src/shell/pins.ts';
import {emptyWorkspace,openNapplet,setGameControls,usesGameControls,type NappletDescriptor} from '../../src/shell/workspace.ts';
import {openWorkspaceController} from '../../src/storage/workspace-controller.ts';
import {deferred,setup} from '../storage/harness.ts';
import {NativeLeases} from '../runtime/native-leases.ts';

const appId = 'reading';
const account = '31'.repeat(32);
const lookup = 'wss://lookup.example.org', network = 'wss://network.example.org';
const bytes = (text:string) => new TextEncoder().encode('<!doctype html><html><head><title>Reading</title></head><body>'+text+'</body></html>');
function sign(created_at:number, label:string, kind:35129|15129=35129) {
  const body = bytes(label);
  const hash = createHash('sha256').update(body).digest('hex');
  const event = finalizeEvent({kind,created_at,content:label,tags:[
    ...(kind === 35129 ? [['d',appId]] : []), ['x',hash],['R','storage'],...(created_at > 1 ? [['O','theme']] : []),
  ]}, new Uint8Array(32).fill(21));
  return {event,body,hash};
}
const first = sign(1,'First'), second = sign(2,'Second'), third = sign(3,'Third');
const address = {kind:35129 as const,pubkey:first.event.pubkey,identifier:appId,relayHints:[]};
const signal = new AbortController().signal;
const allow = async () => true;
const noop = () => {};

async function fixture(t: TestContext) {
  const {database,sqlite} = await setup(t);
  const controller = await openWorkspaceController(database.bindWorkspace({user:account,assertActive:noop}),emptyWorkspace,noop);
  let epoch = 1, user = account;
  const identity = {
    sessionAuthority() {
      const captured = epoch;
      return {user,epoch,assertActive(){ if (epoch !== captured) throw new Error('Expired'); }};
    },
    getSnapshot: () => ({session:{epoch,workspace:controller}}),
  } as unknown as PublishedSessionDependencies['identity'];
  const state = {latest:first, lookup, stage:true, stages:0, reads:0, destinations:[] as string[][]};
  const native = Object.assign(new NativeLeases(),{
    registerPublishedSession: () => true,
    beginPublishedArtifact() { state.stages++; return state.stage ? 'transfer' : null; },
    appendPublishedArtifact: () => true, finishPublishedArtifact: () => 'a'.repeat(64),
    revokePublishedSession:noop, revokeAllPublishedArtifacts:noop, cancelPublishedArtifact:noop,
  });
  const source: PublishedSessionDependencies['source'] = {
    async query(_coordinate,relays,pinned) {
      state.destinations.push([...relays]);
      return [pinned === first.event.id ? first.event : state.latest.event];
    },
    async readHtml(hash) {
      state.reads++;
      return [first,second,third].find(item => item.hash === hash)!.body;
    },
  };
  const published = {sqlite,native,source,lookupRelays:()=>[state.lookup], networkRelays:()=>[network]};
  const owner = createRuntimeOwner(database,identity,native,undefined,published);
  const card = await owner.openPublishedLink(naddrEncode(address),signal,allow);
  owner.discardPublished(card.id);
  controller.change(setGameControls(pinNapplet(emptyWorkspace(),card,0),card,true));
  await controller.flush();
  const workspace = () => controller.getSnapshot().workspace;
  const pin = workspace().pins![0]!;
  const app = database.bindApp({user:account,publisher:pin.publisher,appId,assertActive:noop}).port;
  const storage = (item:NappletDescriptor) => database.bindStorage({user:account,publisher:item.publisher,
    appId,version:item.version,instanceId:item.id,assertActive:noop}).port;
  state.latest = second;
  state.destinations.length = 0;
  t.after(() => owner.revokeAllPublished());
  return {owner,state,workspace,controller,pin,app,storage,sqlite,ports:{...published,identity},
    changeUser(){ epoch++; user = '42'.repeat(32); }};
}

type Service = ReturnType<typeof createPinUpdates>;
async function idle(service:Service) {
  if (!service.getSnapshot().busy) return;
  await new Promise<void>(resolve => {
    const done = service.subscribe(() => {
      if (!service.getSnapshot().busy) { done(); resolve(); }
    });
  });
}

test('foreground checks coalesce, cache across restarts, back off offline and respect manual scope',async t => {
  const {ports,pin,state,changeUser} = await fixture(t);
  let time = 20 * DAY;
  let queries = 0, offline = false;
  const service = createPinUpdates({...ports,backgroundSource:{
    ...ports.source,
    async queryBatch(filters,relays) {
      queries++;
      assert.deepEqual(relays,[lookup]);
      assert.deepEqual(filters,[{kind:35129,pubkey:pin.publisher,identifier:appId}]);
      if (offline) throw new Error('Offline');
      return [second.event];
    },
  }},() => time);
  t.after(service.stop);
  t.mock.timers.enable({apis:['setTimeout']});
  const resume = async () => {
    service.foreground(false);
    service.foreground(true);
    t.mock.timers.tick(1000);
    await idle(service);
  };
  service.start();
  await idle(service);
  await resume();
  const checked = service.getSnapshot().entries[0]!;
  assert.equal(checked.checkedAt,time);
  assert.equal(checked.eventId,second.event.id);
  assert.equal(queries,1);
  assert.equal(state.reads,1);
  assert.equal(state.stages,1);
  await resume();
  service.stop();
  service.start();
  await idle(service);
  time += DAY - 1;
  service.foreground(true);
  t.mock.timers.tick(500);
  assert.equal(queries,1);
  time += 1;
  offline = true;
  await resume();
  assert.equal(queries,2);
  assert.deepEqual(service.getSnapshot().entries[0],{...checked,failed:true});
  await resume();
  assert.equal(queries,2);
  await service.setManualOnly(true);
  service.stop(); service.start();
  await idle(service);
  time += DAY;
  await resume();
  assert.equal(service.getSnapshot().manualOnly,true);
  assert.equal(queries,2);
  await Promise.all([service.checkNow(),service.checkNow()]);
  assert.equal(queries,3);
  assert.deepEqual(service.getSnapshot().entries[0],{...checked,failed:true});
  changeUser();
  service.stop(); service.start();
  await idle(service);
  assert.equal(service.getSnapshot().entries[0]?.eventId,undefined);
  assert.equal(service.getSnapshot().manualOnly,false);
  assert.equal(retryUpdate(pin,{key:'key',failures:8},time).retryAt,time+6*60*60_000);
});

test('automatic retry keeps stale evidence and recovers while active, clearing only the installed badge',async t => {
  const {ports,owner,pin,state,workspace,controller} = await fixture(t);
  let time = DAY;
  const service = createPinUpdates(ports,() => time);
  t.after(service.stop);
  t.mock.timers.enable({apis:['setTimeout']});
  service.start();
  service.foreground(true);
  await idle(service);
  const tick = async (ms:number) => {
    time += ms;
    t.mock.timers.tick(ms);
    await idle(service);
  };
  const entry = () => service.getSnapshot().entries[0]!;
  assert.equal(entry().pin,pin);
  assert(Object.isFrozen(pin));
  await tick(1000);
  const original = entry();
  assert.equal(original.eventId,second.event.id);
  controller.change(openNapplet(workspace(),pin));
  await controller.flush();
  assert.equal(entry().pin,workspace().pins?.[0]);
  state.latest = first;
  await tick(DAY);
  assert.deepEqual(entry(),{...original,failed:true});
  state.latest = third;
  await tick(5 * 60_000);
  assert.equal(entry().eventId,third.event.id);
  assert.equal(entry().checkedAt,time);
  assert.equal(entry().failed,false);
  const next = await owner.preparePublishedUpdate(pin,signal,async review => {
    assert.equal(review.changedCandidate,true);
    assert.equal(review.nextEventId,third.event.id);
    return true;
  },allow,false,'home',second.event.id);
  assert(next);
  await owner.commitPublishedUpdate(pin,next,noop);
  assert.equal(entry().pin,workspace().pins?.[0]);
  assert.equal(entry().pin.eventId,third.event.id);
  assert.equal(entry().eventId,undefined);
  assert.equal(entry().failed,false);
});

test('root and named pins share an exact metadata batch, with invalid and ambiguous results isolated',async t => {
  const {ports,pin,workspace,controller,state} = await fixture(t);
  const root = sign(1,'Root',15129), newer = sign(2,'Root update',15129);
  const rootRef = {pubkey:root.event.pubkey,kind:15129 as const,identifier:'' as const,relayHints:[]};
  const rootPin = {...pin,id:'root',appId:rootAppKey(pin.publisher),eventId:root.event.id,
    version:(await verifyManifest(rootRef,root.event)).aggregateHash};
  const snapshot = {...pin,id:'snapshot',appId:snapshotAppKey(pin.eventId!)};
  controller.change(pinNapplet(pinNapplet(workspace(),rootPin),snapshot));
  await controller.flush();
  assert.deepEqual(eligiblePins([pin,snapshot,...workspace().pins!]),[pin,rootPin]);
  const queries:unknown[] = [];
  let events = [newer.event,second.event,sign(2,'Conflict').event];
  const service = createPinUpdates({...ports,backgroundSource:{
    ...ports.source,
    async queryBatch(coords) { queries.push(coords); return events; },
    async query(_coordinate,_relays,exact) {
      assert.equal(exact,root.event.id);
      return [root.event];
    },
  }});
  t.after(service.stop);
  service.start(); service.foreground(true);
  await idle(service);
  await service.checkNow();
  assert.equal(queries.length,1);
  const [named,base] = service.getSnapshot().entries;
  assert.equal(named?.failed,true);
  assert.equal(named?.checkedAt,undefined);
  assert.equal(base?.eventId,newer.event.id);
  events = [newer.event,{...second.event,sig:'0'.repeat(128)}];
  await service.checkNow();
  assert.equal(service.getSnapshot().entries[0]?.failed,true);
  assert.equal(state.reads,1);
  assert.equal(state.stages,1);
});

test('unpin cancels outstanding results and no stale scan is reused after re-pinning',async t => {
  const {ports,pin,controller,workspace} = await fixture(t);
  const hold = deferred();
  let aborted = false;
  const service = createPinUpdates({...ports,backgroundSource:{...ports.source,async queryBatch(_filters,_relays,signal) {
    signal.addEventListener('abort',() => { aborted = true; });
    await hold.promise;
    return [second.event];
  }}});
  t.after(service.stop);
  service.start(); service.foreground(true);
  await idle(service);
  const waiting = service.checkNow();
  controller.change(unpinNapplet(workspace(),pin));
  controller.change(pinNapplet(workspace(),pin));
  hold.resolve();
  await waiting;
  await controller.flush();
  assert.equal(aborted,true);
  assert.equal(service.getSnapshot().entries[0]?.checkedAt,undefined);
});

test('closed pin update preserves order, defaults, instance data and grants only on durable commit',async t => {
  const {owner,app,pin,storage,workspace,state,sqlite} = await fixture(t);
  await storage(pin).set('draft','kept','instance');
  await storage(pin).set('progress','42');
  const original = await app.readAccessGrant();
  const prepare = () => owner.preparePublishedUpdate(pin,signal,async review => {
    assert.deepEqual(review.previousDomains,['storage']);
    assert.deepEqual(review.optionalDomains,['theme']);
    return true;
  },allow,false,'home',second.event.id);
  state.stage = false;
  await assert.rejects(prepare());
  assert.deepEqual(await app.readAccessGrant(),original);
  state.stage = true;
  const staged = await prepare();
  assert(staged);
  sqlite.faults.push({prefix:'UPDATE selected_versions',mode:'before'});
  await assert.rejects(owner.commitPublishedUpdate(pin,staged,noop));
  owner.discardPublished(staged.id);
  assert.equal(workspace().sessions.length,0);
  assert.deepEqual(await app.readAccessGrant(),original);
  assert.equal(await storage(pin).get('progress'),'42');
  const next = await prepare();
  assert(next);
  await owner.commitPublishedUpdate(pin,next,noop);
  assert.equal(workspace().pins?.[0]?.id,next.id);
  assert.equal(workspace().focusedId,next.id);
  assert.equal(usesGameControls(workspace(),next),true);
  assert.equal(await storage(next).get('draft','instance'),'kept');
  assert.equal(await storage(next).get('progress'),'42');
  assert.deepEqual((await app.readAccessGrant())?.domains,['storage','theme']);
  assert(state.destinations.every(value => value.length === 1 && value[0] === lookup));
});

test('a release changed during version review cannot start an unapproved download', async t => {
  const {owner,pin,state,workspace} = await fixture(t);
  const reviews:string[] = [];
  await assert.rejects(owner.preparePublishedUpdate(pin,signal,async review => {
    reviews.push(review.nextEventId);
    if (review.changedCandidate) return false;
    state.latest = third;
    return true;
  },allow,false,'home',second.event.id));
  assert.deepEqual(reviews,[second.event.id,third.event.id]);
  assert.equal(state.reads,1);
  assert.equal(workspace().pins?.[0],pin);
});

test('moving target must be approved again after access review and a late removed pin cannot commit',async t => {
  const {owner,pin,state,app,workspace,controller} = await fixture(t);
  const reviews:string[] = [];
  const next = await owner.preparePublishedUpdate(pin,signal,async review => {
    reviews.push(review.nextEventId);
    if (reviews.length > 1) assert.equal(review.changedCandidate,true);
    return true;
  },async () => { state.latest = third; return true; },false,'home',second.event.id);
  assert(next);
  assert.deepEqual(reviews,[second.event.id,third.event.id]);
  controller.change(unpinNapplet(workspace(),pin));
  controller.change(pinNapplet(workspace(),pin));
  await controller.flush();
  await assert.rejects(owner.commitPublishedUpdate(pin,next,noop));
  assert.equal(workspace().sessions.length,0);
  assert.deepEqual((await app.readAccessGrant())?.domains,['storage']);
});

test('duplicate cards are refused before review, and the sole remaining card supplies instance data',async t => {
  const {owner,pin,workspace,controller,storage} = await fixture(t);
  const other = {...pin,id:'other'};
  controller.change(openNapplet(openNapplet(workspace(),pin),other));
  await controller.flush();
  await assert.rejects(owner.preparePublishedUpdate(pin,signal,allow,allow,false,'home'),PublishedDuplicateCardsError);
  controller.change({...workspace(),sessions:[other]});
  await controller.flush();
  await storage(other).set('draft','other','instance');
  const next = await owner.preparePublishedUpdate(pin,signal,allow,allow,false,'home');
  assert(next);
  await owner.commitPublishedUpdate(pin,next,noop);
  assert.equal(await storage(next).get('draft','instance'),'other');
  assert.equal(workspace().sessions.length,1);
});

test('changed grants invalidate a staged replacement without reviving the prior access',async t => {
  const {owner,pin,workspace,app} = await fixture(t);
  const current = await app.readAccessGrant();
  assert(current);
  const next = await owner.preparePublishedUpdate(pin,signal,allow,allow,false,'home');
  assert(next);
  await app.revokeAccessGrant(current.revision);
  await assert.rejects(owner.commitPublishedUpdate(pin,next,noop),{code:'CONFLICT'});
  assert.equal(await app.readAccessGrant(),null);
  assert.equal(workspace().pins?.[0],pin);
});

test('Discover uses Network only with authority and cannot commit after account change',async t => {
  const {owner,pin,state,changeUser,workspace} = await fixture(t);
  const exact = await verifyArtifact(await verifyManifest(address,second.event),second.body);
  const next = await owner.prepareLinkUpdate(pin,exact,signal,noop,allow,allow,true);
  assert(next);
  assert.deepEqual(state.destinations,[[lookup,network]]);
  changeUser();
  await assert.rejects(owner.commitPublishedUpdate(pin,next,noop));
  assert.equal(workspace().sessions.length,0);
});

test('Home recovers one interrupted read and stops at one explicit review', async t => {
  const {owner,pin,ports,workspace,state} = await fixture(t);
  const waiting = deferred();
  let attempts = 0, reviews = 0;
  let metrics: LookupMetrics | undefined;
  ports.source.query = async (_coordinate,_relays,_pinned,signal) => {
    attempts++;
    if (attempts === 1) {
      lookupAttempt(signal)!.transient = true;
      throw new Error('Disconnected');
    }
    return [second.event];
  };
  t.mock.timers.enable({apis:['setTimeout']});
  const result = owner.preparePublishedUpdate(pin,signal,async review => {
    reviews++;
    assert.equal(review.nextEventId,second.event.id);
    return false;
  },allow,false,'home',second.event.id,(stage,report) => {
    if (stage === 'waiting') waiting.resolve();
    if (report) metrics = report;
  });
  await waiting.promise;
  assert.equal(attempts,1);
  assert.equal(reviews,0);
  t.mock.timers.tick(400);
  await assert.rejects(result,{code:'PUBLISHED_SESSION_FAILED'});
  assert.equal(attempts,2);
  assert.equal(metrics?.retries,1);
  assert.equal(reviews,1);
  assert.equal(state.reads,1);
  assert.equal(workspace().pins?.[0],pin);
});

for (const change of ['cancel','account','grant','relays','pin','candidate','expiry'] as const) {
  test('Home cannot deliver a pending update after ' + change, async t => {
    const {owner,pin,app,controller,workspace,state,changeUser} = await fixture(t);
    const service = owner.pinUpdates!;
    service.start();
    t.after(service.stop);
    await idle(service);
    await service.setManualOnly(true);
    service.foreground(true);
    await service.checkNow();
    assert.equal(service.getSnapshot().entries[0]?.eventId,second.event.id);
    state.destinations.length = 0;
    const pending = new AbortController();
    const waiting = deferred();
    let reviews = 0;
    t.mock.timers.enable({apis:['setTimeout']});
    nativeRelayReads.setForeground(false);
    t.after(() => nativeRelayReads.setForeground(true));
    const result = owner.preparePublishedUpdate(pin,pending.signal,async () => {
      reviews++;
      return true;
    },allow,false,'home',second.event.id,stage => { if (stage === 'waiting') waiting.resolve(); });
    await waiting.promise;
    switch (change) {
      case 'cancel': pending.abort(); break;
      case 'account': changeUser(); break;
      case 'grant': await app.revokeAccessGrant((await app.readAccessGrant())!.revision); break;
      case 'relays': state.lookup = 'wss://replacement.example.org'; break;
      case 'pin':
        controller.change(unpinNapplet(workspace(),pin));
        controller.change(pinNapplet(workspace(),pin));
        await controller.flush();
        break;
      case 'candidate':
        state.latest = third;
        await service.checkNow();
        assert.equal(service.getSnapshot().entries[0]?.eventId,third.event.id);
        state.destinations.length = 0;
        break;
      case 'expiry': t.mock.timers.tick(30_001); break;
    }
    nativeRelayReads.setForeground(true);
    t.mock.timers.tick(400);
    if (change === 'expiry') await assert.rejects(result,{code:'PUBLISHED_LOOKUP_UNAVAILABLE'});
    else await assert.rejects(result);
    if (change === 'pin') {
      await assert.rejects(owner.preparePublishedUpdate(pin,signal,allow,allow,false,'home',second.event.id),{code:'REVOKED'});
    }
    assert.equal(reviews,0);
    assert.equal(state.destinations.length,0);
    assert.equal(state.reads,1);
    assert.equal(state.stages,1);
    assert.equal(workspace().pins?.find(item => item.appId === pin.appId)?.eventId,first.event.id);
  });
}

test('Home never retries a post-approval relay read, download, verification or failed native stage', async t => {
  const {owner,pin,ports,workspace,state,app} = await fixture(t);
  const source = {...ports.source};
  const grant = await app.readAccessGrant();
  for (const [fault,code] of [
    ['lookup','PUBLISHED_LOOKUP_UNAVAILABLE'],
    ['download','PUBLISHED_DOWNLOAD_UNAVAILABLE'],
    ['hash','PUBLISHED_HASH_MISMATCH'],
    ['stage','PUBLISHED_TRANSFER_FAILED'],
    ['last lookup','PUBLISHED_LOOKUP_UNAVAILABLE'],
  ] as const) {
    let reviews = 0, reads = 0, lookups = 0;
    const stages:string[] = [];
    ports.source.query = async (_coordinate,_relays,_pinned,signal) => {
      lookups++;
      if (lookups === 2 && fault === 'lookup' || lookups === 3 && fault === 'last lookup') {
        assert.equal(lookupAttempt(signal),undefined);
        throw new Error('Interrupted after approval');
      }
      return [second.event];
    };
    ports.source.readHtml = async (...args) => {
      reads++;
      if (fault === 'download') throw new Error('Offline');
      if (fault === 'hash') return first.body;
      return source.readHtml(...args);
    };
    state.stage = fault !== 'stage';
    await assert.rejects(owner.preparePublishedUpdate(pin,signal,async () => {
      reviews++;
      return true;
    },allow,false,'home',second.event.id,stage => stages.push(stage)),{code});
    assert.equal(reviews,1);
    assert.equal(lookups,fault === 'last lookup' ? 3 : 2);
    assert(reads <= 1);
    assert.equal(stages.includes('waiting'),false);
    assert.equal(stages.includes('staging'),fault === 'stage' || fault === 'last lookup');
    assert.equal(workspace().pins?.[0],pin);
    assert.deepEqual(await app.readAccessGrant(),grant);
  }
});

test('an oscillating release cannot repeat a previous prompt or trigger an unapproved download',async t => {
  const {owner,pin,ports,state} = await fixture(t);
  let lookups = 0, reviews = 0;
  ports.source.query = async () => [++lookups === 2 ? third.event : second.event];
  await assert.rejects(owner.preparePublishedUpdate(pin,signal,async () => {
    reviews++;
    return true;
  },allow,false,'home',second.event.id),{code:'PUBLISHED_REVISION_CONFLICT'});
  assert.equal(reviews,1);
  assert.equal(state.reads,1);
});
