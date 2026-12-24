import type { CatalogHandler } from '../../src/routing/routing-catalog.ts';
import type { UploadService } from '../../src/uploads/upload-service.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import { naddrEncode,neventEncode } from 'nostr-tools/nip19';
import { finalizeEvent } from 'nostr-tools/pure';
import { createHash } from 'node:crypto';
import { EMBEDDED_TEST_COORDINATE, EMBEDDED_TEST_EVENT, EMBEDDED_TEST_PUBLISHER,
  getEmbeddedTestHtmlBytes } from '../../src/napplets/embedded-test-fixture.ts';
import { createPublishedSessionCoordinator, type PublishedSessionDependencies } from '../../src/napplets/published-session.ts';
import type { NativePublishedTransferPort } from '../../src/napplets/native-transfer.ts';
import { publishedOpenFailureText } from '../../src/shell/published-settings-actions.ts';
import { registration, setup } from '../storage/harness.ts';
import { descriptorForPublishedArtifact } from '../../src/napplets/published-host-input.ts';
import { verifyArtifact, verifyManifest } from '../../src/napplets/verified-artifact.ts';
import { openConfigStore } from '../../src/presentation/config-store.ts';
import { openWorkspaceController } from '../../src/storage/workspace-controller.ts';
import { createRuntimeOwner } from '../../src/runtime/runtime-owner.ts';
import { emptyWorkspace, openNapplet, closeNapplet, restoreWorkspace, snapshotWorkspace } from '../../src/shell/workspace.ts';
import { NativeLeases } from '../runtime/native-leases.ts';
import { ReviewBusyError } from '../../src/shell/review-slot.ts';
import type { IdentityTransition } from '../../src/security/identity-transition.ts';
import { createApprovalOwner, createUploadOwner } from '../../src/security/approval-owner.ts';
import type { ApprovalOrigin, ApprovalService } from '../../src/security/approval-service.ts';
import {rootAppKey,snapshotAppKey} from '../../src/napplets/published-identity.ts';
import {referenceForPublishedPin,resolvePublishedReference} from '../../src/napplets/resolve-link.ts';
import {publishedRelayFilter} from '../../src/napplets/published-relay-request.ts';
import {SIGNED_ROUTING_ROOT} from '../native/routing/published-root.ts';
import {PUBLISHED_ARTIFACT_CACHE_DATABASE} from '../../src/napplets/published-artifact-cache.ts';
import {decodeNativeRegistration} from '../../src/runtime/capability-protocol.ts';

const USER = '31'.repeat(32);
const SESSION = '58274370-ec8f-4058-a4cc-b63e7e75ca4b';
const LINK = naddrEncode(EMBEDDED_TEST_COORDINATE);
function signedFixture(createdAt: number, appId: string, html: Uint8Array, domains: readonly string[], secret: Uint8Array, title?: string) {
  const htmlHash = createHash('sha256').update(html).digest('hex');
  const aggregate = createHash('sha256').update(`${htmlHash} /index.html\n`).digest('hex');
  return finalizeEvent({ kind: 35129, created_at: createdAt, content: '', tags: [
    ['d', appId], ['path', '/index.html', htmlHash], ['x', aggregate, 'aggregate'],
    ...domains.map(domain => ['requires', domain]), ...(title ? [['title', title]] : []),
  ] }, secret);
}

function native(calls: string[]): NativePublishedTransferPort {
  return {
    registerPublishedSession: id => { calls.push(`register:${id}`); return true; },
    beginPublishedArtifact: () => { calls.push('begin'); return 'upload'; },
    appendPublishedArtifact: () => { calls.push('append'); return true; },
    finishPublishedArtifact: () => { calls.push('finish'); return 'a'.repeat(64); },
    cancelPublishedArtifact: () => { calls.push('cancel'); },
    revokePublishedSession: id => { calls.push(`revoke:${id}`); },
    revokeAllPublishedArtifacts: () => { calls.push('revoke-all'); },
  };
}

test('first open verifies, reviews, caches and stages; pinned restart uses cache without a new review', async t => {
  const { database, sqlite } = await setup(t);
  let epoch = 3, queries = 0, reads = 0, reviews = 0;
  const calls: string[] = [];
  const ports: PublishedSessionDependencies = {
    database, sqlite, native: native(calls), newInstanceId: () => SESSION,
    identity: { sessionAuthority: () => ({ user: USER, epoch, assertActive: () => {
      if (epoch !== 3) throw new Error('stale identity');
    } }), getSnapshot: () => ({ session: { epoch } }) } as PublishedSessionDependencies['identity'],
    lookupRelays: () => ['wss://relay.example.org'],
    source: {
      query: async (coordinate, relays, pinned) => {
        queries++;
        assert.deepEqual(coordinate, { kind: 35129, pubkey: EMBEDDED_TEST_PUBLISHER,
          identifier: EMBEDDED_TEST_COORDINATE.identifier });
        assert.deepEqual(relays, ['wss://relay.example.org']);
        if (queries > 1) assert.equal(pinned, EMBEDDED_TEST_EVENT.id);
        return [EMBEDDED_TEST_EVENT];
      },
      readHtml: async () => { reads++; return getEmbeddedTestHtmlBytes(); },
    },
  };
  let workspace = emptyWorkspace();
  const service = createPublishedSessionCoordinator({...ports, currentWorkspace: () => workspace});
  const opened = await service.openLink(LINK, new AbortController().signal, async request => {
    reviews++; assert.deepEqual(request.domains, ['theme']); return true;
  });
  assert.equal(opened.descriptor.eventId, EMBEDDED_TEST_EVENT.id);
  assert.equal(JSON.parse(JSON.parse(opened.hostInput).configuration).fixture, 'published');
  assert.deepEqual(calls.slice(0, 4), [`register:${SESSION}`, 'begin', 'append', 'finish']);
  const row = () => sqlite.raw(PUBLISHED_ARTIFACT_CACHE_DATABASE).prepare('SELECT row_id FROM verified_published_artifacts').get()?.row_id;
  const originalRow = row();
  opened.revoke();
  const reopened = await service.reopenPinned(opened.descriptor, new AbortController().signal,
    async () => { assert.fail('saved exact grant must reopen silently'); });
  assert.equal(JSON.parse(reopened.hostInput).eventId, opened.descriptor.eventId);
  opened.revoke();
  assert.equal(calls.filter(call => call === `revoke:${SESSION}`).length, 1);
  assert.equal(row(), originalRow);
  assert.equal(queries, 1);
  assert.equal(reads, 1);
  assert.equal(reviews, 1);
  reopened.revoke();
  workspace = {...workspace, pins: [{...opened.descriptor, eventId: 'f'.repeat(64)}]};
  const conflictingService = createPublishedSessionCoordinator({...ports, currentWorkspace: () => workspace,
    source: {...ports.source, query: async () => [EMBEDDED_TEST_EVENT]}});
  await assert.rejects(conflictingService.openLink(LINK, new AbortController().signal, async () =>
    assert.fail('conflicting Home pin must be detected before review')), {code: 'PUBLISHED_PIN_CONFLICT'});
  epoch++;
  assert.throws(() => reopened.assertActive());
});


test('explicit Settings open retains bounded loader reasons before consent or staging', async t => {
  const { database, sqlite } = await setup(t);
  const html = getEmbeddedTestHtmlBytes();
  const hash = createHash('sha256').update(html).digest('hex');
  const event = finalizeEvent({ kind: 5129, created_at: 1_800_000_000, content: 'Snapshot',
    tags: [['x', hash]] }, new Uint8Array(32).fill(37));
  const link = neventEncode({ id: event.id, kind: 5129, author: event.pubkey });
  const lookupError = new Error('private relay diagnostics');
  const downloadError = new Error('private server diagnostics');
  const calls: string[] = [];
  let active = true;
  const coordinator = (source: PublishedSessionDependencies['source']) => createPublishedSessionCoordinator({
    database, sqlite, source, native: native(calls), newInstanceId: () => SESSION,
    lookupRelays: () => ['wss://relay.example.org'],
    identity: { sessionAuthority: () => ({ user: USER, epoch: 3, assertActive() {
      if (!active) throw new Error('private identity diagnostics');
    } }), getSnapshot: () => ({ session: { epoch: 3 } }) } as PublishedSessionDependencies['identity'],
  });
  const source = { query: async () => [event], readHtml: async () => html };
  const review = async () => assert.fail('an unverified napplet must not request consent');
  const pin = descriptorForPublishedArtifact(await verifyArtifact(await verifyManifest({kind: 5129, eventId: event.id, pubkey: event.pubkey}, event), html), SESSION);
  const outcomes = [
    { query: async () => { throw lookupError; }, code: 'PUBLISHED_LOOKUP_UNAVAILABLE', text: /could not complete its relay lookup/ },
    { query: async () => [], code: 'PUBLISHED_NOT_FOUND', text: /No matching signed publication/ },
    { readHtml: async () => { throw downloadError; }, code: 'PUBLISHED_DOWNLOAD_UNAVAILABLE', text: /could not download the napplet file/ },
    { readHtml: async () => new Uint8Array([0]), code: 'PUBLISHED_HASH_MISMATCH', text: /does not match the hash/ },
  ];
  for (const { code, text, ...override } of outcomes) {
    await assert.rejects(coordinator({ ...source, ...override }).openLink(link, new AbortController().signal, review), error => {
      assert.equal((error as { code?: string }).code, code);
      const message = publishedOpenFailureText(error);
      assert.match(message, text);
      assert.doesNotMatch(message, /private|wss:/);
      return true;
    });
    await assert.rejects(coordinator({ ...source, ...override }).reopenPinned(pin, new AbortController().signal, review), error => {
      assert.equal((error as { code?: string }).code, code);
      const message = publishedOpenFailureText(error, 'saved-pin');
      assert.match(message, code === 'PUBLISHED_NOT_FOUND' ? /The saved version was unavailable/ : text);
      assert.doesNotMatch(message, /private|wss:/);
      return true;
    });
  }

  const cancelled = new AbortController();
  await assert.rejects(coordinator({ ...source, query: async () => {
    cancelled.abort();
    throw lookupError;
  } }).openLink(link, cancelled.signal, review), { code: 'PUBLISHED_SESSION_FAILED' });
  await assert.rejects(coordinator({ ...source, readHtml: async () => {
    active = false;
    throw downloadError;
  } }).openLink(link, new AbortController().signal, review), { code: 'PUBLISHED_SESSION_FAILED' });
  assert.equal(calls.length, 0);
});

test('Settings uses generic copy for unknown and untrusted errors', () => {
  const fallback = 'The napplet could not be opened. Try again.';
  assert.equal(publishedOpenFailureText(new Error('raw native diagnostic')), fallback);
  assert.equal(publishedOpenFailureText({ code: 'PUBLISHED_LOOKUP_UNAVAILABLE', message: 'forged' }), fallback);
  const hostile = new Proxy({}, { getPrototypeOf() { throw new Error('raw proxy diagnostic'); } });
  assert.equal(publishedOpenFailureText(hostile), fallback);
});

test('restored exact pins retain prior game access and require approval before staging Intent', async t => {
  const {database, sqlite} = await setup(t);
  const html = getEmbeddedTestHtmlBytes(), hash = createHash('sha256').update(html).digest('hex');
  const makeEvent = (appId: string, domain: string, seed: number) => finalizeEvent({
    kind: 35129, created_at: 1_800_000_001, content: appId,
    tags: [['d', appId], ['x', hash], ['R', domain]],
  }, new Uint8Array(32).fill(seed));
  const game = makeEvent('saved-game', 'theme', 3);
  const handler = makeEvent('saved-handler', 'intent', 4);
  const register = async (event: typeof game, domain: string, id: string) => {
    const appId = event.tags[0]![1]!;
    const owner = registration({user: USER, publisher: event.pubkey, appId});
    const store = database.bindApp(owner).port;
    const review = JSON.stringify({profile: 'hypergolic-native-2026-11-06-v1', requested: [domain], domains: [domain]});
    await store.replaceAccessGrant([domain], null, {}, review);
    const manifest = await verifyManifest({kind: 35129, pubkey: event.pubkey, identifier: appId, relayHints: []}, event);
    return {store, review, descriptor: descriptorForPublishedArtifact(await verifyArtifact(manifest, html), id)};
  };
  const oldGame = await register(game, 'theme', SESSION);
  const oldHandler = await register(handler, 'intent', '911fab48-6875-4df7-94f4-62dafbfa03ac');
  const restored = restoreWorkspace(JSON.parse(JSON.stringify(snapshotWorkspace(
    openNapplet(openNapplet(emptyWorkspace(), oldGame.descriptor), oldHandler.descriptor),
  ))));
  const calls: string[] = [];
  const service = createPublishedSessionCoordinator({database, sqlite, native: native(calls),
    newInstanceId: () => SESSION, lookupRelays: () => ['wss://relay.example.org'],
    identity: {sessionAuthority: () => ({user: USER, epoch: 1, assertActive() {}}),
      getSnapshot: () => ({session: {epoch: 1}})} as PublishedSessionDependencies['identity'],
    source: {query: async coordinate => {assert.equal(coordinate.kind,35129);return [coordinate.identifier === 'saved-game' ? game : handler];}, readHtml: async () => html},
  });
  const signal = new AbortController().signal;
  const loaded = await service.reopenPinned(restored.sessions[0]!, signal, async () => assert.fail('prior game grant must reopen'));
  assert.equal(loaded.descriptor.eventId, game.id); loaded.revoke();
  const before = calls.slice();
  await assert.rejects(service.reopenPinned(restored.sessions[1]!, signal, async request => {
    assert.equal(request.eventId, handler.id);
    assert.deepEqual(request.domains, ['intent']);
    return false;
  }), error => publishedOpenFailureText(error, 'saved-pin').startsWith('Opening cancelled.'));
  assert.deepEqual(calls, before);
  assert.equal((await oldHandler.store.readAccessGrant())?.supportReview, oldHandler.review);
  const accepted = await service.reopenPinned(restored.sessions[1]!, signal, async () => true);
  assert.deepEqual(JSON.parse(JSON.parse(accepted.hostInput).configuration).domains, ['intent']);
  accepted.revoke();
});

test('publisher root opens by address, retains an exact pin and reviews replaceable revisions separately', async t => {
  const {database,sqlite}=await setup(t), {event,address,html,htmlHash} = SIGNED_ROUTING_ROOT;
  const bytes = new TextEncoder().encode(html), pubkey = event.pubkey, appId = rootAppKey(pubkey);
  const reference = {kind:15129 as const,pubkey,identifier:'' as const,relayHints:[]};
  const lookup = {kind:15129 as const,pubkey,identifier:'' as const};
  const secret = new Uint8Array(32); secret[31] = 2;
  const sign = (tags:string[][]) => finalizeEvent({kind:15129,created_at:event.created_at+1,content:'New revision',tags},secret);
  const tags = event.tags.map(tag=>[...tag]);
  const newer = sign(tags);
  assert.deepEqual(resolvePublishedReference(address),reference);
  assert.throws(()=>resolvePublishedReference(naddrEncode({...reference,identifier:'named'})));
  assert.throws(()=>referenceForPublishedPin('11'.repeat(32),appId,event.id));
  assert.throws(()=>referenceForPublishedPin(pubkey,snapshotAppKey(newer.id),event.id));
  assert.deepEqual(publishedRelayFilter(lookup),{kinds:[15129],authors:[pubkey],limit:32});
  assert.deepEqual(publishedRelayFilter(lookup,event.id),{ids:[event.id],kinds:[15129],authors:[pubkey],limit:32});
  await assert.rejects(verifyManifest(reference,sign([...tags,['d','']])));
  await assert.rejects(verifyManifest({...reference,pubkey:'11'.repeat(32)},event));
  await assert.rejects(verifyManifest({...reference,kind:35129,identifier:'named'},event));
  const calls:string[]=[], pins:(string|null)[]=[], signal=new AbortController().signal;
  let showNew=false;
  const ports:PublishedSessionDependencies={database,sqlite,newInstanceId:()=>SESSION,
    native:{...native(calls),beginPublishedRoot(_id,publisher,eventId,title,_version,hash,length){
      assert.equal(publisher,pubkey); assert.equal(title,'Routing Lab root handler'); assert.equal(hash,htmlHash);
      assert.equal(length,bytes.length); calls.push(eventId); return 'root-upload';
    }},
    identity:{sessionAuthority:()=>({user:USER,epoch:1,assertActive(){}}),getSnapshot:()=>({session:{epoch:1}})} as PublishedSessionDependencies['identity'],
    lookupRelays:()=>['wss://relay.example.org'],
    source:{async query(ref,_,pin){assert.deepEqual(ref,lookup); pins.push(pin); return showNew ? [newer] : [event];},
      async readHtml(hash){assert.equal(hash,htmlHash);return bytes;}}};
  const service=createPublishedSessionCoordinator(ports);
  await assert.rejects(service.openLink(address,signal,async()=>false));
  assert.deepEqual(calls,[]);
  const ready=await service.openLink(address,signal,async review=>{
    assert.deepEqual(review.root,{kind:15129,publisher:pubkey,eventId:event.id,title:'Routing Lab root handler'});
    assert.equal(review.metadata.reference,address); return true;
  });
  const staged=JSON.parse(ready.hostInput), config=JSON.parse(staged.configuration);
  assert.equal(staged.appId,appId); assert.equal(staged.eventId,event.id);
  assert.deepEqual(staged.root,config.root); assert.equal(staged.manifestFormat,'nip-5d');
  assert.deepEqual(decodeNativeRegistration({...config,generation:SESSION}).root,config.root);
  for (const fields of [{root:undefined},{root:{...config.root,publisher:'11'.repeat(32)}},{appId:appId.trim()},{snapshot:{}},{appData:{}},{legacyReadOnly:{}}]) {
    assert.throws(()=>decodeNativeRegistration({...config,...fields,generation:SESSION}));
  }
  ready.revoke();
  const reg=registration({user:USER,publisher:pubkey,appId,version:ready.descriptor.version});
  await database.bindStorage(reg).port.set('record','root');
  for (const other of [{publisher:pubkey,appId:appId.trim()},{publisher:pubkey,appId:snapshotAppKey(event.id)},
    {publisher:'11'.repeat(32),appId:rootAppKey('11'.repeat(32))},{user:'22'.repeat(32),appId}]) {
    assert.equal(await database.bindStorage({...reg,...other}).port.get('record'),null);
    assert.equal(await database.bindApp({...reg,...other}).port.readAccessGrant(),null);
  }
  const saved=restoreWorkspace(snapshotWorkspace(openNapplet(emptyWorkspace(),ready.descriptor))).sessions[0]!;
  const restarted=createPublishedSessionCoordinator(ports);
  const previousLookups=pins.length;
  const reopened=await restarted.reopenPinned(saved,signal,async()=>assert.fail('saved root grant expected'));
  assert.equal(reopened.artifact.manifest.id,event.id);assert.equal(pins.length,previousLookups);reopened.revoke();
  showNew=true;
  const next=await restarted.prepareUpdate(saved,signal,async review=>{
    assert.equal(review.previousEventId,event.id);assert.equal(review.nextEventId,newer.id);return true;
  },async()=>assert.fail('unchanged access should retain grant'));
  assert.equal(next?.descriptor.appId,appId); assert.equal(next?.artifact.manifest.id,newer.id);next?.revoke();
  sqlite.raw(PUBLISHED_ARTIFACT_CACHE_DATABASE).prepare('DELETE FROM verified_published_artifacts').run();
  await assert.rejects(restarted.reopenPinned(saved,signal,async()=>assert.fail('replacement cannot satisfy a pin')));
  assert.equal(pins.at(-1),event.id);
});

test('exact snapshots isolate same-HTML grants, data and cache across restore and refetch', async t => {
  const {database,sqlite}=await setup(t);
  const html=getEmbeddedTestHtmlBytes(), hash=createHash('sha256').update(html).digest('hex');
  const secret=new Uint8Array(32).fill(35);
  const sign=(created_at:number)=>finalizeEvent({kind:5129,created_at,content:'Immutable fixture',
    tags:[['x',hash],['title','Exact snapshot'],['R','storage'],['O','intent'],['A','35129:'+'1'.repeat(64)+':other']]},secret);
  const [first,second]=[sign(1),sign(2)];
  const lookups: unknown[]=[],calls:string[]=[];
  let hideExact=false;
  const ports:PublishedSessionDependencies={database,sqlite,newInstanceId:()=>SESSION,
    native:{...native(calls),beginPublishedSnapshot(_session,publisher,eventId,title,_version,htmlHash,length){
      assert.equal(publisher,first.pubkey);assert.equal(title,'Exact snapshot');assert.equal(htmlHash,hash);
      assert.equal(length,html.byteLength);calls.push(eventId);return 'snapshot-upload';
    }},
    identity:{sessionAuthority:()=>({user:USER,epoch:1,assertActive(){}}),
      getSnapshot:()=>({session:{epoch:1}})} as PublishedSessionDependencies['identity'],
    lookupRelays:()=>['wss://relay.example.org'],
    source:{async query(reference,relays,pin){
      assert.equal(reference.kind,5129);assert.deepEqual(relays,['wss://relay.example.org']);assert.equal(pin,null);
      lookups.push(reference);return hideExact?[second]:reference.eventId===first.id?[first,second]:[second];
    },async readHtml(expected){assert.equal(expected,hash);return html;}}};
  const coordinator=createPublishedSessionCoordinator(ports), signal=new AbortController().signal;
  const link=(event:typeof first)=>neventEncode({id:event.id,kind:5129,author:event.pubkey,relays:['wss://untrusted.example.org']});
  const one=await coordinator.openLink(link(first),signal,async review=>{
    assert.deepEqual(review.snapshot,{kind:5129,eventId:first.id,title:'Exact snapshot'});
    return true;
  });
  const claimed=JSON.parse(one.hostInput);
  assert.deepEqual(claimed.snapshot,JSON.parse(claimed.configuration).snapshot);
  assert.equal(claimed.appId,snapshotAppKey(first.id));
  assert.equal(claimed.eventId,first.id);
  const projection={...JSON.parse(claimed.configuration),generation:SESSION};
  assert.deepEqual(decodeNativeRegistration(projection).snapshot,claimed.snapshot);
  for(const patch of [{snapshot:undefined},{snapshot:{...claimed.snapshot,eventId:second.id}},
    {snapshot:{...claimed.snapshot,eventId:'a'.repeat(63)+'\n'}},{snapshot:{...claimed.snapshot,title:'Injected\nkind'}},
    {appId:claimed.appId.trim()},{fixture:'state-lab'},{legacyReadOnly:{}},{appData:{}}]){
    assert.throws(()=>decodeNativeRegistration({...projection,...patch}));
  }
  assert.equal(calls.includes('begin'),false);
  one.revoke();

  const named=registration({user:USER,publisher:first.pubkey,appId:snapshotAppKey(first.id).trim(),version:one.descriptor.version});
  const selected={...named,appId:one.descriptor.appId};
  await database.bindStorage(selected).port.set('only-here','exact');
  assert.equal(await database.bindStorage(named).port.get('only-here'),null);
  assert.equal(await database.bindStorage({...selected,appId:snapshotAppKey(second.id)}).port.get('only-here'),null);
  assert.equal(await database.bindApp(named).port.readAccessGrant(),null);
  const before=calls.slice();
  await assert.rejects(coordinator.openLink(link(second),signal,async review=>{
    assert.equal(review.snapshot?.eventId,second.id);return false;
  }));
  assert.deepEqual(calls,before);
  const persisted=await database.bindWorkspace({user:USER,assertActive(){}}).port.save(
    snapshotWorkspace(openNapplet(emptyWorkspace(),one.descriptor)),null);
  const pin=restoreWorkspace(persisted.snapshot).sessions[0]!;
  const reopened=await createPublishedSessionCoordinator(ports).reopenPinned(pin,signal,async()=>assert.fail('saved grant expected'));
  assert.equal(reopened.artifact.manifest.id,first.id);assert.equal(lookups.length,2);reopened.revoke();
  const cache=sqlite.raw(PUBLISHED_ARTIFACT_CACHE_DATABASE);
  cache.prepare('DELETE FROM verified_published_artifacts').run();
  hideExact=true;
  await assert.rejects(coordinator.reopenPinned(pin,signal,async()=>assert.fail('wrong event cannot reach review')));
  assert.deepEqual(lookups.at(-1),{kind:5129,eventId:first.id,pubkey:first.pubkey});
  await assert.rejects(coordinator.prepareUpdate(pin,signal,async()=>assert.fail('snapshot is immutable'),async()=>false));
});

test('unsupported requested capabilities warn without granting unsupported domains; denial prevents launch', async t => {
  const { database, sqlite } = await setup(t);
  const html = getEmbeddedTestHtmlBytes();
  const appId = 'unsupported-capabilities';
  const event = signedFixture(1_800_000_003, appId, html, ['webrtc', 'cvm'], new Uint8Array(32).fill(8));
  const calls: string[] = [];
  const service = createPublishedSessionCoordinator({
    database, sqlite, native: native(calls), newInstanceId: () => SESSION,
    identity: { sessionAuthority: () => ({ user: USER, epoch: 1, assertActive: () => undefined }),
      getSnapshot: () => ({ session: { epoch: 1 } }) } as PublishedSessionDependencies['identity'],
    lookupRelays: () => ['wss://relay.example.org'],
    source: { query: async () => [event], readHtml: async () => new Uint8Array(html) },
  });
  const link = naddrEncode({ kind: 35129, pubkey: event.pubkey, identifier: appId });
  const deniedDomains: (readonly string[])[] = [];
  await assert.rejects(service.openLink(link, new AbortController().signal, async review => {
    deniedDomains.push(review.unsupportedDomains); return false;
  }), error => publishedOpenFailureText(error).startsWith('Opening cancelled.'));
  assert.deepEqual(deniedDomains, [['webrtc']]);
  assert.equal(calls.length, 0);
  const opened = await service.openLink(link, new AbortController().signal, async review => {
    assert.deepEqual(review.domains, ['cvm', 'webrtc']);
    assert.deepEqual(review.unsupportedDomains, ['webrtc']); return true;
  });
  assert.deepEqual(JSON.parse(JSON.parse(opened.hostInput).configuration).domains, ['cvm']);
  assert(calls.includes('finish'));
  opened.revoke();
  const staged = [...calls];
  await assert.rejects(service.openLink(link, new AbortController().signal, async review => {
    assert.equal(review.metadata.legacyManifest, true);
    assert.equal(review.eventId, event.id);
    return false;
  }), error => publishedOpenFailureText(error).startsWith('Opening cancelled.'));
  assert.deepEqual(calls, staged);
  const reopened = await service.reopenPinned(opened.descriptor, new AbortController().signal, async () => {
    assert.fail('unchanged support warning is remembered across reopen');
  });
  reopened.revoke();
});

test('denial and identity change during review never register a native published session', async t => {
  const { database, sqlite } = await setup(t);
  let epoch = 1;
  const calls: string[] = [];
  const service = createPublishedSessionCoordinator({ database, sqlite, native: native(calls),
    newInstanceId: () => SESSION, lookupRelays: () => ['wss://relay.example.org'],
    identity: { sessionAuthority: () => ({ user: USER, epoch, assertActive: () => {
      if (epoch !== 1) throw new Error('stale identity');
    } }), getSnapshot: () => ({ session: { epoch } }) } as PublishedSessionDependencies['identity'],
    source: { query: async () => [EMBEDDED_TEST_EVENT], readHtml: async () => getEmbeddedTestHtmlBytes() },
  });
  await assert.rejects(service.openLink(LINK, new AbortController().signal, async () => false));
  assert.equal(calls.length, 0);
  await assert.rejects(service.openLink(LINK, new AbortController().signal, async () => {
    epoch++; return true;
  }));
  assert.equal(calls.length, 0);
});

test('workspace runtime consumes the reviewed artifact once and revokes it on close', async t => {
  const { database, sqlite } = await setup(t);
  let epoch = 5, workspace = emptyWorkspace();
  const calls: string[] = [];
  const leases = Object.assign(new NativeLeases(), native(calls));
  const identity = {
    sessionAuthority: () => ({ user: USER, epoch, assertActive: () => { if (epoch !== 5) throw new Error('stale'); } }),
    getSnapshot: () => ({ session: { epoch, workspace: { getSnapshot: () => ({ workspace, error: null }) } } }),
  } as unknown as Pick<IdentityTransition, 'sessionAuthority' | 'getSnapshot'>;
  const owner = createRuntimeOwner(database, identity, leases, {published: {
    sqlite, native: leases, lookupRelays: () => ['wss://relay.example.org'],
    source: { query: async () => [EMBEDDED_TEST_EVENT], readHtml: async () => getEmbeddedTestHtmlBytes() },
  }});
  const descriptor = await owner.openPublishedLink(LINK, new AbortController().signal, async () => true);
  workspace = openNapplet(workspace, descriptor);
  const binding = await owner.openPublished(descriptor, new AbortController().signal, async () => {
    assert.fail('saved grant does not need a second review');
  });
  assert.equal(JSON.parse(binding.publishedArtifact).sessionId, descriptor.id);
  await assert.rejects(owner.openPublished(descriptor, new AbortController().signal, async () => true), { code: 'CONFLICT' });
  workspace = closeNapplet(workspace, descriptor.id);
  binding.revoke();
  assert(calls.includes(`revoke:${descriptor.id}`));
  binding.receive({ type: 'capability', sessionId: descriptor.id, generation: 'native-generation', token: 'token' });
  assert.equal(leases.finishCalls, 0);
  epoch++;
});

test('reopening an old display title refreshes it only after exact pin verification', async t => {
  const { database, sqlite } = await setup(t);
  const html = getEmbeddedTestHtmlBytes(), appId = 'n-26115e0d25b';
  const event = signedFixture(1_800_000_001, appId, html, ['theme'], new Uint8Array(32).fill(7), 'Murder Mice');
  const link = naddrEncode({ kind: 35129, pubkey: event.pubkey, identifier: appId });
  let workspace = emptyWorkspace();
  const store = {getSnapshot: () => ({workspace,error:null}), change: (next: typeof workspace) => { workspace = next; }};
  const identity = {
    sessionAuthority: () => ({ user: USER, epoch: 2, assertActive: () => undefined }),
    getSnapshot: () => ({ session: { epoch: 2, workspace: store } }),
  } as unknown as Pick<IdentityTransition, 'sessionAuthority' | 'getSnapshot'>;
  const calls: string[] = [];
  const leases = Object.assign(new NativeLeases(), native(calls));
  const owner = createRuntimeOwner(database, identity, leases, {published: {
    sqlite, native: leases, lookupRelays: () => ['wss://relay.example.org'],
    source: { query: async () => [event], readHtml: async () => new Uint8Array(html) },
  }});
  const descriptor = await owner.openPublishedLink(link, new AbortController().signal, async () => true);
  assert.equal(descriptor.title, 'Murder Mice');
  owner.discardPublished(descriptor.id);
  const saved = {...descriptor, title: appId};
  const wrong = {...descriptor, eventId: 'f'.repeat(64)};
  workspace = openNapplet(workspace, wrong);
  await assert.rejects(owner.openPublished(wrong, new AbortController().signal, async () => assert.fail('wrong pin')));
  workspace = openNapplet(emptyWorkspace(), saved);
  const binding = await owner.openPublished(saved, new AbortController().signal, async () => assert.fail('remembered grant'));
  assert.deepEqual(workspace.sessions, [descriptor]);
  binding.ready('verified-generation');
  assert.equal(owner.publishedReadyGeneration(saved), 'verified-generation');
  assert.equal(binding.checkpoint, null);
  assert.equal(owner.canSuspend(saved), false);
  assert.equal(owner.trySuspend(saved), false);
  assert.equal(owner.publishedReadyGeneration(saved), 'verified-generation');
  assert.throws(() => owner.publishedReadyGeneration(wrong), {code:'REVOKED'});
  const answer = {generation: 'verified-generation', id: 'idle-1'};
  let current: string | null = answer.id;
  Object.assign(leases, {checkpointAvailable: (generation: string, id: string, consume: boolean) => {
    if (generation !== answer.generation || id !== current) return false;
    if (consume) current = null;
    return true;
  }});
  assert.equal(owner.idle(saved, answer, false), null, 'The card on screen stays loaded');
  workspace = {...workspace, home: true};
  assert.equal(owner.idle(saved, null, true), null, 'No answer yet');
  assert.equal(owner.idle(saved, {...answer, generation: 'old-generation'}, true), null);
  assert.equal(owner.idle(saved, {...answer, id: 'idle-0'}, true), null);
  assert.equal(owner.idle(saved, answer, false), 'answered');
  assert.equal(owner.publishedReadyGeneration(saved), 'verified-generation');
  assert.equal(owner.idle(saved, answer, true), 'answered');
  assert.equal(owner.publishedReadyGeneration(saved), null);
  assert.equal(owner.idle(saved, null, false), 'empty', 'Nothing runs in this card any more');
  assert.equal(owner.idle(wrong, null, false), null);
  binding.revoke();
  current = answer.id;
  const bundled = {id: 'bundled-1', source: 'bundled', title: 'UX Lab', appId: 'ux-lab', version: 'a'.repeat(64)} as (typeof workspace.sessions)[number];
  assert.equal(owner.idle(bundled, answer, true), null, 'The card is not open');
  workspace = {...workspace, sessions: [...workspace.sessions, bundled]};
  assert.equal(owner.idle(bundled, null, true), null, 'No answer yet');
  assert.equal(owner.idle(bundled, answer, true), 'answered', 'A bundled napplet can be unloaded too');
});

test('published relay approval needs the live verified session and its native generation', async t => {
  const { database, sqlite } = await setup(t);
  const html = getEmbeddedTestHtmlBytes();
  const appId = 'published-approval-test';
  const event = signedFixture(1_800_000_001, appId, html, ['relay', 'theme'], new Uint8Array(32).fill(7));
  const link = naddrEncode({ kind: 35129, pubkey: event.pubkey, identifier: appId });
  let workspace = emptyWorkspace();
  const identity = {
    sessionAuthority: () => ({ user: USER, epoch: 2, assertActive: () => undefined }),
    getSnapshot: () => ({ session: { epoch: 2, workspace: { getSnapshot: () => ({ workspace, error: null }) } } }),
  } as unknown as Pick<IdentityTransition, 'sessionAuthority' | 'getSnapshot'>;
  const leases = Object.assign(new NativeLeases(), native([]));
  let offered: ApprovalOrigin | null = null;
  const approvals = { enqueue: (_token: string, _destinations: readonly string[], origin: ApprovalOrigin) => {
    offered = origin; return true;
  }, close: () => undefined } as unknown as ApprovalService;
  const owner = createRuntimeOwner(database, identity, leases, {approvals: { service: approvals, destinations: () => ['wss://relay.example.org'] }, published: { sqlite, native: leases, lookupRelays: () => ['wss://relay.example.org'],
      source: { query: async () => [event], readHtml: async () => new Uint8Array(html) } }});
  const descriptor = await owner.openPublishedLink(link, new AbortController().signal, async request => {
    assert.deepEqual(request.domains, ['relay', 'theme']); return true;
  });
  workspace = openNapplet(workspace, descriptor);
  const binding = await owner.openPublished(descriptor, new AbortController().signal, async () => {
    assert.fail('saved exact grant must not ask again');
  });
  const generation = 'native-generation';
  binding.receive({ type: 'capability', sessionId: descriptor.id, generation, token: 'native-token', lane: 'approval' });
  assert(offered);
  const origin = offered as ApprovalOrigin;
  const approvalOwner = createApprovalOwner(identity, candidate => owner.assertPublishedApproval(candidate));
  assert.doesNotThrow(() => approvalOwner.assertActive(origin));
  assert.throws(() => approvalOwner.assertActive({ ...origin, generation: 'other-generation' }));
  assert.throws(() => approvalOwner.assertActive({ ...origin, appId: 'other-app' }));
  binding.revoke();
  assert.throws(() => approvalOwner.assertActive(origin));
});

test('verified update is inert until explicit review and cannot roll back to an older event', async t => {
  const { database, sqlite } = await setup(t);
  const appId = 'published-update-test';
  const originalHtml = getEmbeddedTestHtmlBytes();
  const updatedHtml = new TextEncoder().encode(new TextDecoder().decode(originalHtml).replace('fixture-loaded', 'fixture-updated'));
  const key = new Uint8Array(32).fill(11);
  const oldEvent = signedFixture(1_800_000_001, appId, originalHtml, ['theme'], key, 'Original title');
  const newEvent = signedFixture(1_800_000_002, appId, updatedHtml, ['theme'], key, 'Updated title');
  const link = naddrEncode({ kind: 35129, pubkey: oldEvent.pubkey, identifier: appId });
  const calls: string[] = [];
  let epoch = 1, latest = oldEvent;
  let readsMessages = true;
  const refused: unknown[] = [];
  const service = createPublishedSessionCoordinator({ database, sqlite, native: native(calls),
    readsMessages: ({user, version}) => readsMessages && user === USER && version === oldEvent.tags[2]![1],
    newInstanceId: (() => { let next = 0; return () => `00000000-0000-4000-8000-${String(++next).padStart(12, '0')}`; })(),
    lookupRelays: () => ['wss://relay.example.org'],
    identity: { sessionAuthority: () => ({ user: USER, epoch, assertActive: () => { if (epoch !== 1) throw new Error('stale'); } }),
      getSnapshot: () => ({ session: { epoch } }) } as PublishedSessionDependencies['identity'],
    source: { query: async (_coordinate, _relays, pinned) => pinned === oldEvent.id ? [oldEvent] : [latest],
      readHtml: async hash => new Uint8Array(hash === oldEvent.tags[1]![2] ? originalHtml : updatedHtml) },
  });
  const opened = await service.openLink(link, new AbortController().signal, async () => true);
  const count = calls.length;
  const oldPin = {...opened.descriptor, title: appId};
  latest = newEvent;
  await assert.rejects(service.prepareUpdate(oldPin, new AbortController().signal,
    async request => { refused.push([request.legacyManifest, request.readsMessages, request.nextEventId]); return false; }, async () => true));
  assert.deepEqual(refused, [[true, true, newEvent.id]]);
  assert.equal(calls.length, count);
  const cancelled = new AbortController();
  await assert.rejects(service.prepareUpdate(opened.descriptor, cancelled.signal,
    async () => { cancelled.abort(); return true; }, async () => true));
  assert.equal(calls.length, count);
  await assert.rejects(service.prepareUpdate(opened.descriptor, new AbortController().signal,
    async () => { epoch = 2; return true; }, async () => true));
  assert.equal(calls.length, count);
  epoch = 1; readsMessages = false;
  const updated = await service.prepareUpdate(oldPin, new AbortController().signal,
    async request => { assert.equal('readsMessages' in request, false); assert.equal(request.previousEventId, oldEvent.id); return true; }, async () => {
      assert.fail('unchanged capability grant must not be reviewed again');
    });
  assert(updated);
  assert.equal(updated.descriptor.eventId, newEvent.id);
  assert.equal(updated.descriptor.title, 'Updated title');
  assert.notEqual(updated.descriptor.id, opened.descriptor.id);
  assert.notEqual(updated.descriptor.version, opened.descriptor.version);
  opened.revoke();
  assert.equal(await service.prepareUpdate(updated.descriptor, new AbortController().signal,
    async () => { assert.fail('same event is not an update'); }, async () => true), null);
  latest = oldEvent;
  await assert.rejects(service.prepareUpdate(updated.descriptor, new AbortController().signal,
    async () => { assert.fail('rollback cannot be reviewed'); }, async () => true), {code: 'PUBLISHED_REVISION_CONFLICT'});
  updated.revoke();
  epoch++;
});

test('accepted runtime update consumes a new native session at the old workspace position', async t => {
  const { database, sqlite } = await setup(t);
  const appId = 'workspace-update-test', key = new Uint8Array(32).fill(19);
  const firstHtml = getEmbeddedTestHtmlBytes();
  const secondHtml = new TextEncoder().encode(new TextDecoder().decode(firstHtml).replace('fixture-loaded', 'new-version-loaded'));
  const firstEvent = signedFixture(1_800_000_010, appId, firstHtml, ['theme'], key);
  const secondEvent = signedFixture(1_800_000_011, appId, secondHtml, ['theme'], key);
  let latest = firstEvent;
  const controller = await openWorkspaceController(database.bindWorkspace({user: USER, assertActive() {}}), emptyWorkspace, () => {});
  const identity = {
    sessionAuthority: () => ({ user: USER, epoch: 1, assertActive: () => undefined }),
    getSnapshot: () => ({ session: { epoch: 1, workspace: controller } }),
  } as unknown as Pick<IdentityTransition, 'sessionAuthority' | 'getSnapshot'>;
  const calls: string[] = [];
  const leases = Object.assign(new NativeLeases(), native(calls));
  const owner = createRuntimeOwner(database, identity, leases, {published: { sqlite, native: leases,
    lookupRelays: () => ['wss://relay.example.org'],
    source: { query: async () => [latest], readHtml: async hash =>
      new Uint8Array(hash === firstEvent.tags[1]![2] ? firstHtml : secondHtml) },
  }});
  const link = naddrEncode({ kind: 35129, pubkey: firstEvent.pubkey, identifier: appId });
  const first = await owner.openPublishedLink(link, new AbortController().signal, async () => true);
  controller.change(openNapplet(controller.getSnapshot().workspace, first));
  await controller.flush();
  const storageOwner = {user: USER, publisher: first.publisher, appId, version: first.version, instanceId: first.id, assertActive() {}};
  const original = database.bindStorage(storageOwner).port;
  await original.set('shared', 'before update');
  await original.set('instance', 'this card', 'instance');
  const firstBinding = await owner.openPublished(first, new AbortController().signal, async () => true);
  latest = secondEvent;
  const next = await owner.preparePublishedUpdate(first, new AbortController().signal,
    async request => { assert.equal(request.nextEventId, secondEvent.id); return true; },
    async () => { assert.fail('unchanged grant must not prompt'); });
  assert(next);
  await owner.commitPublishedUpdate(first, next, () => {});
  const workspace = controller.getSnapshot().workspace;
  const updated = database.bindStorage({...storageOwner, version: next.version, instanceId: next.id}).port;
  assert.equal(await updated.get('shared'), 'before update');
  assert.equal(await updated.get('instance', 'instance'), 'this card');
  assert.equal(await original.get('instance', 'instance'), 'this card');
  const reopened = await database.bindWorkspace(storageOwner).port.load();
  assert.equal(reopened?.snapshot.sessions[0]?.id, next.id);
  owner.discardPublished(first.id);
  const secondBinding = await owner.openPublished(next, new AbortController().signal, async () => {
    assert.fail('prepared update must not reopen');
  });
  assert.equal(workspace.sessions[0]!.id, next.id);
  assert.equal(workspace.focusedId, next.id);
  assert.equal(JSON.parse(secondBinding.publishedArtifact).eventId, secondEvent.id);
  assert(calls.includes(`revoke:${first.id}`));
  firstBinding.revoke(); secondBinding.revoke();
});

test('changed update access needs a second review before any new native session', async t => {
  const { database, sqlite } = await setup(t);
  const appId = 'published-access-update-test', key = new Uint8Array(32).fill(23);
  const html = getEmbeddedTestHtmlBytes();
  const original = signedFixture(1_800_000_020, appId, html, ['theme'], key);
  const changed = signedFixture(1_800_000_021, appId, html, ['relay', 'theme'], key);
  const calls: string[] = [];
  let latest = original, nextId = 0;
  const service = createPublishedSessionCoordinator({ database, sqlite, native: native(calls),
    newInstanceId: () => `00000000-0000-4000-8000-${String(++nextId).padStart(12, '0')}`,
    lookupRelays: () => ['wss://relay.example.org'],
    identity: { sessionAuthority: () => ({ user: USER, epoch: 1, assertActive: () => undefined }),
      getSnapshot: () => ({ session: { epoch: 1 } }) } as PublishedSessionDependencies['identity'],
    source: { query: async (_coordinate, _relays, pinned) => pinned === original.id ? [original] : [latest],
      readHtml: async () => new Uint8Array(html) },
  });
  const link = naddrEncode({ kind: 35129, pubkey: original.pubkey, identifier: appId });
  const opened = await service.openLink(link, new AbortController().signal, async () => true);
  const before = calls.length;
  latest = changed;
  await assert.rejects(service.prepareUpdate(opened.descriptor, new AbortController().signal,
    async request => { assert.deepEqual(request.domains, ['relay', 'theme']); return true; },
    async request => { assert.deepEqual(request.domains, ['relay', 'theme']); return false; }));
  assert.equal(calls.length, before);
  const accepted = await service.prepareUpdate(opened.descriptor, new AbortController().signal,
    async () => true, async request => { assert.deepEqual(request.domains, ['relay', 'theme']); return true; });
  assert(accepted);
  assert.equal(accepted.descriptor.eventId, changed.id);
  assert.equal(calls.filter(call => call.startsWith('register:')).length, 2);
  latest = signedFixture(1_800_000_022, appId, html, ['relay', 'theme', 'cvm'], key);
  const registrations = calls.filter(call => call.startsWith('register:')).length;
  const updateDomains: (readonly string[])[] = [];
  const consentReviews: { domains: readonly string[]; unsupported: readonly string[] }[] = [];
  await assert.rejects(service.prepareUpdate(accepted.descriptor, new AbortController().signal,
    async request => { updateDomains.push(request.domains); return true; },
    async request => { consentReviews.push({ domains: request.domains, unsupported: request.unsupportedDomains }); return false; }),
    { code: 'PUBLISHED_SESSION_FAILED' });
  assert.deepEqual(updateDomains, [['cvm', 'relay', 'theme']]);
  assert.deepEqual(consentReviews, [{ domains: ['cvm', 'relay', 'theme'], unsupported: [] }]);
  assert.equal(calls.filter(call => call.startsWith('register:')).length, registrations);
  const withCvm = await service.prepareUpdate(accepted.descriptor, new AbortController().signal,
    async () => true, async request => { assert.deepEqual(request.domains, ['cvm', 'relay', 'theme']); return true; });
  assert(withCvm);
  const registration = JSON.parse(JSON.parse(withCvm.hostInput).configuration);
  assert.equal(registration.cvmProfile, 'directory-free-v2');
  assert.ok(registration.domains.includes('cvm'));
  opened.revoke(); accepted.revoke(); withCvm.revoke();
});


test('published upload consent feeds the current workspace/native generation and revokes with its binding', async t => {
  const {database, sqlite} = await setup(t);
  const html = getEmbeddedTestHtmlBytes(), appId = 'published-upload-test';
  const event = signedFixture(1_800_000_004, appId, html, ['resource','upload'], new Uint8Array(32).fill(12));
  let workspace = emptyWorkspace(), offered: ApprovalOrigin | null = null;
  const identity = {sessionAuthority: () => ({user: USER, epoch: 2, assertActive: () => undefined}),
    getSnapshot: () => ({session: {epoch: 2, workspace: {getSnapshot: () => ({workspace, error: null})}}})} as unknown as Pick<IdentityTransition, 'sessionAuthority' | 'getSnapshot'>;
  const leases = Object.assign(new NativeLeases(), native([]));
  const uploads = {enqueue: (_token: string, origin: ApprovalOrigin) => {offered = origin; return true;}, close: () => undefined} as unknown as UploadService;
  const owner = createRuntimeOwner(database, identity, leases, {published: {sqlite, native: leases, lookupRelays: () => ['wss://relay.example.org'], source: {query: async () => [event], readHtml: async () => new Uint8Array(html)}}, uploads});
  const link = naddrEncode({kind: 35129, pubkey: event.pubkey, identifier: appId});
  await assert.rejects(owner.openPublishedLink(link, new AbortController().signal, async () => false));
  const descriptor = await owner.openPublishedLink(link, new AbortController().signal, async request => {
    assert.deepEqual(request.domains, ['resource','upload']); return true;
  });
  workspace = openNapplet(workspace, descriptor);
  const binding = await owner.openPublished(descriptor, new AbortController().signal, async () => {assert.fail('saved exact grant must not review again');});
  assert.deepEqual(JSON.parse(JSON.parse(binding.publishedArtifact).configuration).domains, ['resource','upload']);
  binding.receive({type: 'capability', sessionId: descriptor.id, generation: 'native-generation', token: 'upload-token', lane: 'upload'});
  assert(offered); const origin = offered as ApprovalOrigin;
  const guard = createUploadOwner(identity, candidate => owner.assertPublishedUpload(candidate));
  assert.doesNotThrow(() => guard.assertActive(origin));
  for (const changed of [{...origin, generation: 'foreign'}, {...origin, publisher: 'f'.repeat(64)}, {...origin, appId: 'foreign'}, {...origin, version: 'f'.repeat(64)}, {...origin, instanceId: 'foreign'}, {...origin, user: 'f'.repeat(64)}, {...origin, epoch: 3}]) assert.throws(() => guard.assertActive(changed));
  binding.revoke(); assert.throws(() => guard.assertActive(origin));
});

test('exact discovery review binds staging, then transfers lifetime to the mounted published session', async t => {
  const { database, sqlite } = await setup(t);
  let workspace = emptyWorkspace();
  const calls: string[] = [];
  const transfer = native(calls);
  let register = true;
  const leases = Object.assign(new NativeLeases(), transfer, {
    registerPublishedSession: (id: string) => register && transfer.registerPublishedSession(id),
  });
  const identity = {
    sessionAuthority: () => ({ user: USER, epoch: 1, assertActive: () => {} }),
    getSnapshot: () => ({ session: { epoch: 1, workspace: { getSnapshot: () => ({ workspace, error: null }) } } }),
  } as unknown as Pick<IdentityTransition, 'sessionAuthority' | 'getSnapshot'>;
  const owner = createRuntimeOwner(database, identity, leases, {published: {
    sqlite, native: leases, lookupRelays: () => ['wss://relay.example.org'],
    networkRelays: () => ['wss://directory.example.org', 'wss://relay.example.org'],
    source: { query: async (_coordinate, relays, pinned, _signal, discovery) => {
      assert.equal(pinned, null);
      assert.equal(discovery, true);
      assert.deepEqual(relays, ['wss://relay.example.org', 'wss://directory.example.org']);
      return [EMBEDDED_TEST_EVENT];
    }, readHtml: async () => getEmbeddedTestHtmlBytes() },
  }});
  let focused = true;
  const sourceActive = () => { if (!focused) throw new Error('Caller unfocused'); };
  const signal = new AbortController();
  const artifact = await owner.resolveNappletLink(LINK, signal.signal, sourceActive, true);
  assert.equal(artifact.manifest.id, EMBEDDED_TEST_EVENT.id);
  const busy = new ReviewBusyError();
  await assert.rejects(owner.prepareNappletLink(artifact, signal.signal, sourceActive, async changesAccess => {
    assert.equal(changesAccess, true);
    throw busy;
  }), error => error === busy);
  assert.equal(calls.length, 0);

  await assert.rejects(owner.prepareNappletLink(artifact, signal.signal, sourceActive, async changesAccess => {
    assert.equal(changesAccess, true);
    focused = false;
    return true;
  }));
  assert.equal(calls.length, 0);

  focused = true;
  const descriptor = await owner.prepareNappletLink(artifact, signal.signal, sourceActive, async changesAccess => {
    assert.equal(changesAccess, true);
    return true;
  });
  assert.equal(descriptor.eventId, EMBEDDED_TEST_EVENT.id);
  assert.deepEqual(calls, [`register:${descriptor.id}`, 'begin', 'append', 'finish']);
  workspace = openNapplet(workspace, descriptor);
  focused = false;
  signal.abort();
  const binding = await owner.openPublished(descriptor, new AbortController().signal, async () => {
    assert.fail('The exact prepared artifact already owns the reviewed grant');
  });
  assert.equal(owner.publishedReadyGeneration(descriptor), null);
  binding.ready('mounted-exact-target');
  assert.equal(owner.publishedReadyGeneration(descriptor), 'mounted-exact-target');
  binding.revoke();
  assert.equal(owner.publishedReadyGeneration(descriptor), null);

  focused = true;
  await assert.rejects(owner.prepareNappletLink(artifact, new AbortController().signal, sourceActive, async changesAccess => {
    assert.equal(changesAccess, false);
    throw busy;
  }, descriptor), error => error === busy);
  assert.equal(calls.filter(call => call.startsWith('register:')).length, 1);

  await assert.rejects(owner.prepareNappletLink(artifact, new AbortController().signal, sourceActive, async changesAccess => {
    assert.equal(changesAccess, false);
    return false;
  }, descriptor));
  register = false;
  await assert.rejects(owner.prepareNappletLink(artifact, new AbortController().signal, sourceActive, async () => true, descriptor),
    {code: 'PUBLISHED_TRANSFER_FAILED'});
  assert.equal(calls.filter(call => call.startsWith('register:')).length, 1);
});

test('named repeat opens resolve the selected relay roles before reusing only the account’s exact signed body', async t => {
  const { database, sqlite } = await setup(t);
  const html = getEmbeddedTestHtmlBytes();
  const hash = createHash('sha256').update(html).digest('hex');
  const event = (created_at: number, content: string) => finalizeEvent({kind: 35129, created_at, content,
    tags: [['d', 'repeat'], ['x', hash], ['R', 'theme']]}, new Uint8Array(32).fill(48));
  const first = event(1, 'First'), second = event(2, 'Second'), conflict = event(2, 'Conflict');
  const link = naddrEncode({kind: 35129, pubkey: first.pubkey, identifier: 'repeat'});
  const lookup = 'wss://lookup.example.org', network = 'wss://network.example.org';
  const queries: string[][] = [];
  let events = [first], user = USER, reads = 0, online = true;
  const ports: PublishedSessionDependencies = {
    database, sqlite, native: native([]), newInstanceId: () => SESSION,
    identity: {sessionAuthority: () => ({user, epoch: 1, assertActive() {}}),
      getSnapshot: () => ({session: {epoch: 1}})} as PublishedSessionDependencies['identity'],
    lookupRelays: () => [lookup], networkRelays: () => [network],
    source: {async query(_coordinate, relays) {queries.push([...relays]); return events;},
      async readHtml() {reads++; if (!online) throw Error('offline'); return html;}},
  };
  const service = createPublishedSessionCoordinator(ports), signal = new AbortController().signal;
  const opened = await service.openLink(link, signal, async () => true);
  online = false;
  // A held prepared artifact and then a cold account-scoped SQLite row both survive a mirror outage.
  assert.equal((await service.resolveExact(link, signal, () => {}, true)).manifest.id, first.id);
  opened.revoke();
  const cold = createPublishedSessionCoordinator(ports);
  for (let index = 0; index < 7; index++) {
    assert.equal((await cold.resolveExact(link, signal, () => {})).manifest.id, first.id);
  }
  (await cold.openLink(link, signal, async () => { throw Error('existing exact consent'); })).revoke();
  assert.equal(reads, 1);
  assert.deepEqual(queries, [[lookup], [lookup, network], ...Array.from({length: 8}, () => [lookup])]);
  events = [second, conflict];
  await assert.rejects(cold.resolveExact(link, signal, () => {}), {code: 'PUBLISHED_REVISION_CONFLICT'});
  assert.equal(reads, 1);
  events = [second, first];
  await assert.rejects(cold.resolveExact(link, signal, () => {}), {code: 'PUBLISHED_DOWNLOAD_UNAVAILABLE'});
  online = true;
  assert.equal((await cold.resolveExact(link, signal, () => {})).manifest.id, second.id);
  events = [first];
  online = false;
  user = '42'.repeat(32);
  await assert.rejects(cold.resolveExact(link, signal, () => {}), {code: 'PUBLISHED_DOWNLOAD_UNAVAILABLE'});
  user = USER;
  sqlite.raw(PUBLISHED_ARTIFACT_CACHE_DATABASE).prepare('UPDATE verified_published_artifacts SET html = ?').run(new Uint8Array(html.length));
  await assert.rejects(cold.resolveExact(link, signal, () => {}), {code: 'PUBLISHED_DOWNLOAD_UNAVAILABLE'});
  assert.equal(reads, 5);
});

for (const kind of [15129,35129] as const) test(`kind ${kind} nearby update review checks the timestamp tie, normal grants and room revocation offline`,async t=>{
  const {database,sqlite}=await setup(t);
  const appId='garden', secret=new Uint8Array(32).fill(9);
  const body=(label:string)=>new TextEncoder().encode('<!doctype html><html><head><title>Garden</title></head><body>'+label+'</body></html>');
  const name=kind===35129?[['d',appId]]:[];
  const releases=['theme','relay'].map(domain=>{
    const bytes=body(domain);
    const event=finalizeEvent({kind,created_at:23,content:'Garden',
      tags:[...name,['x',createHash('sha256').update(bytes).digest('hex')],['R',domain]]},secret);
    return {event,bytes};
  }).sort((a,b)=>a.event.id.localeCompare(b.event.id));
  const {event:next,bytes:nextBody}=releases[0]!,{event:previous,bytes:oldBody}=releases[1]!;
  const coordinate=kind===15129?{kind,identifier:'' as const,pubkey:next.pubkey,relayHints:[]}:
    {kind,identifier:appId,pubkey:next.pubkey,relayHints:[]};
  const artifact=await verifyArtifact(await verifyManifest(coordinate,next),nextBody);
  const link=naddrEncode(coordinate),signal=new AbortController().signal,calls:string[]=[];
  let online=true,available=false,access=true;
  const check=()=>{if(!access)throw Error('revoked');};
  const service=createPublishedSessionCoordinator({database,sqlite,native:{...native(calls),beginPublishedRoot:()=> 'root-upload'},newInstanceId:()=>SESSION,
    identity:{sessionAuthority:()=>({user:USER,epoch:1,assertActive:()=>{}}),
      getSnapshot:()=>({session:{epoch:1}})} as PublishedSessionDependencies['identity'],
    lookupRelays:()=>{assert.ok(online);return ['wss://relay.example.org'];},
    source:{query:async()=>{assert.ok(online);return [previous];},readHtml:async()=>{assert.ok(online);return oldBody;}},
    neighborUpdates:{available:async()=>available?'Garden':undefined,installed:async()=>assert.fail(),
      candidate:async(_owner,_pin,installed)=>{
        assert.equal(installed.id,previous.id);
        assert.equal(installed.created_at,previous.created_at);
        return available?{artifact,neighborhood:'Garden',assertActive:check}:null;
      }},
  });
  const opened=await service.openLink(link,signal,async()=>true);
  online=false;
  const prep=(review:(request:{neighborhood?:string})=>Promise<boolean>,grant:()=>Promise<boolean>)=>
    service.prepareUpdate(opened.descriptor,signal,review,grant,true);
  assert.equal(await prep(async()=>assert.fail(),async()=>assert.fail()),null);
  available=true;
  await assert.rejects(prep(async request=>{assert.equal(request.neighborhood,'Garden');return false;},async()=>assert.fail()));
  await assert.rejects(prep(async()=>{access=false;return true;},async()=>assert.fail()));
  access=true;let grants=0;
  const ready=await prep(async()=>true,async()=>{grants++;return true;});
  assert.ok(ready); assert.equal(grants,1);assert.equal(ready.descriptor.eventId,next.id);
  ready.assertUpdateSource!();access=false;
  assert.throws(()=>ready.assertUpdateSource!(),/revoked/);
  ready.revoke();opened.revoke();
});

test('development snapshots enter ordinary signature, HTML, consent, cache and transfer checks', async t => {
  const {database, sqlite} = await setup(t);
  const html = new TextDecoder().decode(getEmbeddedTestHtmlBytes());
  const hash = createHash('sha256').update(html).digest('hex');
  const event = finalizeEvent({kind: 5129, created_at: 1_800_000_000, content: 'Private preview',
    tags: [['x', hash], ['R', 'theme']]}, new Uint8Array(32).fill(41));
  const link = neventEncode({id: event.id, kind: 5129, author: event.pubkey});
  const calls: string[] = [];
  let reads = 0, publicQueries = 0;
  const valid = JSON.stringify({event, html});
  let file: string | null = valid;
  const service = createPublishedSessionCoordinator({
    database, sqlite, native: {...native(calls), beginPublishedSnapshot(_id, publisher, id) {
      assert.equal(id, event.id);
      assert.equal(publisher, event.pubkey);
      calls.push('snapshot');
      return 'upload';
    }}, newInstanceId: () => SESSION,
    identity: {sessionAuthority: () => ({user: USER, epoch: 3, assertActive() {}}),
      getSnapshot: () => ({session: {epoch: 3}})} as PublishedSessionDependencies['identity'],
    lookupRelays: () => ['wss://relay.example.org'],
    source: {
      readDevelopmentSnapshot: async id => {reads++; assert.equal(id, event.id); return file;},
      query: async () => {publicQueries++; return [];},
      readHtml: async () => assert.fail('local previews never download HTML'),
    },
  });
  const open = (review: () => Promise<boolean>) => service.openLink(link, new AbortController().signal, review);
  const unexpected = async () => assert.fail('unverified artifact requested access');
  for (file of ['{', JSON.stringify({event, html, extra: true}), JSON.stringify({event, html: html + ' '}),
    JSON.stringify({event: {...event, sig: '0'.repeat(128)}, html}), valid + ' '.repeat(1024 * 1024)]) {
    await assert.rejects(open(unexpected));
  }
  assert.equal(publicQueries, 0);
  assert.equal(calls.length, 0);
  file = null;
  await assert.rejects(open(unexpected), {code: 'PUBLISHED_NOT_FOUND'});
  await assert.rejects(service.openLink(LINK, new AbortController().signal, unexpected));
  assert.equal(publicQueries, 2);
  assert.equal(reads, 6);
  file = valid;
  await assert.rejects(open(async () => false));
  assert.equal(calls.length, 0);
  const opened = await service.openLink(link, new AbortController().signal, async request => {
    assert.deepEqual(request.domains, ['theme']); return true;
  });
  assert.equal(opened.descriptor.eventId, event.id);
  assert.equal(opened.descriptor.appId, snapshotAppKey(event.id));
  assert.ok(calls.includes('finish'));
  opened.revoke();
  file = null;
  const reopened = await service.reopenPinned(opened.descriptor, new AbortController().signal, unexpected);
  assert.equal(reopened.descriptor.eventId, event.id);
  assert.equal(publicQueries, 2);
  assert.equal(reads, 8);
  reopened.revoke();
});

test('an embedded named media release uses normal access review and an exact published pin offline', async t => {
  const {database, sqlite} = await setup(t);
  const html = getEmbeddedTestHtmlBytes();
  const hash = createHash('sha256').update(html).digest('hex');
  const identifier = 'embedded-audio';
  const event = finalizeEvent({kind:35129, created_at:1_800_000_001, content:'Embedded audio test', tags:[
    ['d',identifier],['x',hash],['R','media'],['R','storage'],['O','resource'],
  ]}, new Uint8Array(32).fill(7));
  const coordinate = {kind:35129 as const, pubkey:event.pubkey, identifier, relayHints:[]};
  const manifest = await verifyManifest(coordinate,event);
  const corrupt = html.slice();
  corrupt[0] = corrupt[0]! ^ 1;
  await assert.rejects(verifyArtifact(manifest,corrupt));
  await assert.rejects(verifyManifest({...coordinate,identifier:'other'},event));
  const artifact = await verifyArtifact(manifest,html);
  const calls:string[] = [];
  const offline = async ():Promise<never> => assert.fail('Unexpected network request');
  const service = createPublishedSessionCoordinator({
    database, sqlite, native:native(calls), newInstanceId:()=>SESSION,
    identity:{sessionAuthority:()=>({user:USER,epoch:3,assertActive:()=>{}}),
      getSnapshot:()=>({session:{epoch:3}})} as PublishedSessionDependencies['identity'],
    lookupRelays:()=>[], source:{query:offline, readHtml:offline},
  });
  const signal = new AbortController().signal;
  const launch = (accept:boolean) => service.prepareExact(artifact,{assertActive:()=>{},
    reviewLaunch:async changes => { assert.equal(changes,true); return accept; }},signal);
  await assert.rejects(launch(false));
  assert.deepEqual(calls,[]);
  const ready = await launch(true);
  assert.ok(ready);
  assert.equal(ready.descriptor.source,'published');
  assert.equal(ready.descriptor.eventId,event.id);
  const config = JSON.parse(JSON.parse(ready.hostInput).configuration);
  assert.equal(config.mediaProfile,'owners-background-audio-v1');
  assert.equal(config.fixture,'published');
  assert.deepEqual(config.domains,['media','resource','storage']);
  ready.revoke();
  const restored = await service.reopenPinned(ready.descriptor,signal,offline);
  assert.equal(JSON.parse(restored.hostInput).eventId,event.id);
  restored.revoke();
});

test('packaged audio opens offline with ordinary consent and updates without crossing account boundaries', async t => {
  const { database, sqlite } = await setup(t);
  const controller = await openWorkspaceController(database.bindWorkspace({user: USER, assertActive() {}}), emptyWorkspace, () => {});
  const identity = {
    sessionAuthority: () => ({user:USER, epoch:1, assertActive() {}}),
    getSnapshot: () => ({session:{epoch:1, workspace:controller}}),
  } as unknown as Pick<IdentityTransition, 'sessionAuthority' | 'getSnapshot'>;
  const html = getEmbeddedTestHtmlBytes();
  const newer = new TextEncoder().encode(new TextDecoder().decode(html).replace('fixture-loaded', 'new-edition'));
  const appId = 'listening-test';
  const sign = (bytes:Uint8Array, created_at:number) => finalizeEvent({
    kind:35129, created_at, content:'Listening test', tags:[
      ['d',appId],['x',createHash('sha256').update(bytes).digest('hex')],['R','media'],['R','storage'],['O','resource'],
    ],
  },new Uint8Array(32).fill(23));
  const first = sign(html,1_800_000_001);
  const second = sign(newer,1_800_000_002);
  const link = naddrEncode({kind:35129,pubkey:first.pubkey,identifier:appId});
  const calls:string[] = [];
  const nativePort = Object.assign(new NativeLeases(), native(calls));
  const packaged = [{eventId:first.id, signedEvent:first, readHtml:() => html}];
  let online = false;
  const query = async () => { assert(online, 'unrequested network access'); return [second]; };
  const readHtml = async () => { assert(online, 'unrequested artifact fetch'); return newer; };
  const owner = createRuntimeOwner(database,identity,nativePort, {published: {
    sqlite, native:nativePort, lookupRelays:()=>['wss://relay.example.org'], source:{query,readHtml}, packaged,
  }});
  const signal = new AbortController().signal;
  const open = (id:string) => owner.openPublishedLink(link,signal,async () => true,id);
  await assert.rejects(open(second.id));
  await assert.rejects(owner.openPublishedLink(link,signal,async () => false,first.id));
  packaged[0]!.signedEvent = second;
  await assert.rejects(open(first.id));
  packaged[0]!.signedEvent = first;
  packaged[0]!.readHtml = () => newer;
  await assert.rejects(open(first.id));
  assert.deepEqual(calls,[]);
  packaged[0]!.readHtml = () => html;
  const card = await owner.openPublishedLink(link,signal,async review => {
    assert.equal(review.publisher,first.pubkey);
    assert.equal(review.eventId,first.id);
    return true;
  },first.id);
  assert.equal(card.source,'published');
  controller.change(openNapplet(controller.getSnapshot().workspace,card));
  await controller.flush();
  const noPrompt = async ():Promise<never> => assert.fail('unexpected review');
  const before = await owner.openPublished(card,signal,noPrompt);
  const config = JSON.parse(JSON.parse(before.publishedArtifact).configuration);
  assert.equal(config.mediaProfile,'owners-background-audio-v1');
  assert.equal(config.fixture,'published');
  const scope = {user:USER,publisher:first.pubkey,appId,version:card.version,instanceId:card.id,assertActive() {}};
  const key = 'podcast.library.v1';
  const state = JSON.stringify({queue:['b'],current:'a',positions:{a:1200},bookmarks:[{id:'a',time:25}],
    followed:{show:'Test'},rates:{show:1.5},offline:['b'],pendingWifi:['c']});
  await database.bindStorage(scope).port.set(key,state);
  online = true;
  const next = await owner.preparePublishedUpdate(card,signal,async review => review.nextEventId === second.id,noPrompt);
  assert(next);
  await owner.commitPublishedUpdate(card,next,()=>{});
  owner.discardPublished(card.id);
  assert.throws(() => before.readyGeneration());
  online = false;
  const after = await owner.openPublished(next,signal,noPrompt);
  assert.equal(JSON.parse(after.publishedArtifact).eventId, second.id);
  const updated = {...scope,version:next.version,instanceId:next.id};
  assert.equal(await database.bindStorage(updated).port.get(key),state);
  for (const outsider of [{user:'37'.repeat(32)}, {publisher:'41'.repeat(32)}, {appId:'other'}]) {
    assert.equal(await database.bindStorage({...updated,...outsider}).port.get(key),null);
  }
  after.revoke();
  owner.discardPublished(next.id);
  const control = database.bindApp(updated).port;
  const grant = await control.readAccessGrant();
  assert(grant);
  await control.revokeAccessGrant(grant.revision);
  let reviewed = false;
  await assert.rejects(owner.openPublished(next,signal,async request => {
    reviewed = true;
    assert.equal(request.eventId,second.id);
    return false;
  }));
  assert(reviewed);
  assert.equal(await database.bindStorage(updated).port.get(key),state);
});

test('saved data and settings follow a napplet across a link open and a rollback, and only after a review', async t => {
  const { database, sqlite } = await setup(t);
  const appId = 'saved-data-test', key = new Uint8Array(32).fill(29);
  const firstHtml = getEmbeddedTestHtmlBytes();
  const secondHtml = new TextEncoder().encode(new TextDecoder().decode(firstHtml).replace('fixture-loaded', 'second-loaded'));
  const event = (order: number, html: Uint8Array) => signedFixture(1_800_000_100 + order, appId, html, ['storage', 'config'], key);
  const events = [event(0, firstHtml), event(1, secondHtml), event(2, firstHtml)] as const;
  let latest = events[0]!, nextId = 0;
  const controller = await openWorkspaceController(database.bindWorkspace({user: USER, assertActive() {}}), emptyWorkspace, () => {});
  const identity = {
    sessionAuthority: () => ({ user: USER, epoch: 1, assertActive: () => undefined }),
    getSnapshot: () => ({ session: { epoch: 1, workspace: controller } }),
  } as unknown as Pick<IdentityTransition, 'sessionAuthority' | 'getSnapshot'>;
  const leases = Object.assign(new NativeLeases(), native([]), {newInstanceId: () => `00000000-0000-4000-8000-${String(++nextId).padStart(12, '0')}`});
  const records = new Map<string, string>();
  const settings = await openConfigStore({isAvailableAsync: async () => true, getItemAsync: async name => records.get(name) ?? null,
    setItemAsync: async (name, value) => { records.set(name, value); }, deleteItemAsync: async name => { records.delete(name); }},
  async text => createHash('sha256').update(text).digest('hex'), 6);
  const owner = createRuntimeOwner(database, identity, leases, {published: { sqlite, settings, native: leases,
    lookupRelays: () => ['wss://relay.example.org'],
    source: { query: async (_coordinate, _relays, pinned) => [events.find(item => item.id === pinned) ?? latest],
      readHtml: async hash => new Uint8Array(hash === events[0]!.tags[1]![2] ? firstHtml : secondHtml) },
  }});
  const link = naddrEncode({ kind: 35129, pubkey: events[0]!.pubkey, identifier: appId });
  const signal = new AbortController().signal;
  const scope = (version: string) => ({user: USER, publisher: events[0]!.pubkey, appId, version, instanceId: 'any', assertActive() {}});
  const notes = (version: string) => database.bindStorage(scope(version)).port;
  const save = (version: string, theme: string) => settings.change(scope(version),
    () => ({format: 1, ordinary: {theme}, secrets: {'["token"]': theme + '-token', '["other"]': theme + '-other'}}));

  const first = await owner.openPublishedLink(link, signal, async request => { assert.equal(request.savedData, undefined); return true; });
  await notes(first.version).set('note', 'mine');
  await save(first.version, 'dark');
  owner.discardPublished(first.id);

  latest = events[1]!;
  await assert.rejects(owner.openPublishedLink(link, signal, async request => {
    assert.equal(request.savedData?.from, first.version);
    return false;
  }), {stage: 'review-cancelled'});
  assert.equal(await notes(events[1]!.tags[2]![1]!).get('note'), null);
  const reviews: unknown[] = [];
  // A napplet opened by another one has its access already. Only the data question remains.
  const handler = {title: 'Notes', publisher: latest.pubkey, appId, version: latest.tags[2]![1]!, eventId: latest.id} as unknown as CatalogHandler;
  const second = await owner.prepareInstalled(handler, signal, async request => { reviews.push([request.accessGranted, request.savedData]); return true; });
  assert.deepEqual(reviews, [[true, {from: first.version, bytes: 8, ownBytes: 0}]]);
  assert.equal(await notes(second.version).get('note'), 'mine');
  controller.change(openNapplet(controller.getSnapshot().workspace, second));
  await controller.flush();
  await notes(second.version).set('note', 'latest');
  // Opening another version is not an update. Each version keeps its own settings.
  assert.deepEqual((await settings.read(scope(second.version))).ordinary, {});
  assert.deepEqual((await settings.read(scope(first.version))).ordinary, {theme: 'dark'});
  await save(second.version, 'light');

  latest = events[2]!;
  const rollback = await owner.preparePublishedUpdate(second, signal, async request => {
    assert.equal(request.nextVersion, first.version);
    assert.deepEqual(request.savedData, {from: second.version, bytes: 10, ownBytes: 8});
    assert.deepEqual(request.settings, {secrets: ['["token"]', '["other"]']});
    return {ownData: true, keepSecrets: true};
  }, async () => assert.fail('unchanged access needs no review'));
  assert(rollback);
  await owner.commitPublishedUpdate(second, rollback, () => {});
  assert.equal(await notes(first.version).get('note'), 'mine');
  assert.equal(await notes(second.version).get('note'), 'latest');
  assert.deepEqual(await settings.read(scope(first.version)), {format: 1, ordinary: {theme: 'light'}, secrets: {'["token"]': 'light-token', '["other"]': 'light-other'}});
  assert.equal(records.size, 1);
});
