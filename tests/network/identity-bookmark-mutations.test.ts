import assert from 'node:assert/strict';
import test from 'node:test';
import {nip44} from 'nostr-tools';
import {finalizeEvent, getPublicKey, type NostrEvent} from 'nostr-tools/pure';
import {parseBookmarkMutation, type BookmarkMutation} from '../../src/lists/bookmarks-contract.ts';
import {createBookmarkMutations} from '../../src/lists/bookmark-mutation.ts';
import {captureEventSnapshot} from '../../src/security/event-snapshot.ts';
import type {RelayQueryService} from '../../src/network/native-relay-query.ts';

const key = new Uint8Array(32).fill(37), user = getPublicKey(key);
const conversation = nip44.getConversationKey(key, user);
const relay = 'wss://relay.nostr.net/';
const target = 'a'.repeat(64), other = 'b'.repeat(64), publicTarget = 'c'.repeat(64);
const clock = Math.floor(Date.now() / 1000);
const signal = () => new AbortController().signal;
const active = () => {};
const add: BookmarkMutation = {action:'add',create:true,items:[target]};
const remove: BookmarkMutation = {action:'remove',create:false,items:[target]};
function setup() {
  const relayState = {also: null as NostrEvent | null, latest: null as NostrEvent | null, incomplete: false, supported: true, encryptions: 0};
  const queries: RelayQueryService = {
    destinations: () => [relay],
    async query() { throw Error('Unexpected unbounded query'); },
    async queryDetailed(_filters, _signal, active, settings) {
      active();
      assert.equal(settings?.completeRelays, true);
      return {events: [relayState.latest, relayState.also].flatMap(event => event ? [{event}] : []), incomplete: relayState.incomplete};
    },
  };
  const mutations = createBookmarkMutations(queries, {
    async supported() { return relayState.supported; },
    async decrypt(_owner, event) { return nip44.decrypt(event.content, conversation); },
    async encrypt(_owner, tags) { relayState.encryptions++; return nip44.encrypt(JSON.stringify(tags), conversation); },
  }, () => clock * 1000);
  function signed(tags: string[][], created_at = clock - 1) {
    const content = nip44.encrypt(JSON.stringify(tags), conversation);
    return sign({kind:10003,content,created_at,tags:[['e',publicTarget,'wss://old.nostr.net/'], ['client','fixture']]});
  }
  function sign(template: {kind:number; content:string; created_at:number; tags: readonly (readonly string[])[]}) {
    return JSON.parse(JSON.stringify(finalizeEvent({...template,tags:template.tags.map(tag=>[...tag])},key))) as NostrEvent;
  }
  return {relayState, mutations, signed, sign,
    prepare: (request = add) => mutations.prepare(user,'generation','request',request,signal(),active)};
}
test('private add appends one reference and preserves all public and private entries exactly', async () => {
  const h=setup(), original = h.signed([['e',other,'wss://hint.nostr.net/'], ['x','unknown metadata field']]);
  h.relayState.latest = original;
  const plan = await h.prepare({...add, items:[target,target]});
  assert.equal(plan.status,'prepared');
  if (plan.status !== 'prepared') return;
  assert.deepEqual(plan.event.tags,original.tags);
  assert.ok(!JSON.stringify(plan.event).includes(target));
  assert.deepEqual(JSON.parse(nip44.decrypt(plan.event.content,conversation)),
    [['e',other,'wss://hint.nostr.net/'], ['x','unknown metadata field'], ['e',target]]);
  const snapshot = captureEventSnapshot(plan.event,user,[relay]);
  assert.equal(h.mutations.bind(user,'wrong-generation','request',snapshot),null);
  assert.equal(h.mutations.bind(user,'generation','another-id',snapshot),null);
  const guard = h.mutations.bind(user,'generation','request',snapshot)!;
  assert.deepEqual(guard.counts, {added:1,removed:0,skipped:1});
  assert.equal(h.mutations.bind(user,'generation','request',snapshot),null);
  await guard.revalidate(signal(),active);
  const exact = h.sign(plan.event);
  h.relayState.latest = exact;
  await guard.confirm(exact.id,signal(),active);
  guard.release();
});

test('private remove preserves public visibility, removes matching duplicates and detects no change', async () => {
  const h=setup();
  h.relayState.latest = h.signed([['e',target,'first'],['e',other],['e',target,'second']]);
  const plan = await h.prepare(remove);
  assert.equal(plan.status,'prepared');
  if (plan.status !== 'prepared') return;
  assert.deepEqual(plan.event.tags,h.relayState.latest.tags);
  assert.deepEqual(JSON.parse(nip44.decrypt(plan.event.content,conversation)), [['e',other]]);
  h.mutations.revoke('generation');
  h.relayState.latest = h.signed([['e',other]]);
  assert.deepEqual(await h.prepare(remove), {status:'unchanged',counts:{added:0,removed:0,skipped:1}});
  assert.equal(h.relayState.encryptions,1);
});

test('required create, signer and full read failures do not produce a tentative replacement', async () => {
  const h=setup();
  await assert.rejects(h.prepare({...add,create:false}), /list-not-found/);
  h.relayState.supported=false;
  await assert.rejects(h.prepare(), /private-items-unsupported/);
  h.relayState.supported=true;
  h.relayState.incomplete=true;
  await assert.rejects(h.prepare(), /list-unavailable/);
  assert.equal(h.relayState.encryptions,0);
});

test('a concurrent replacement is caught both before signing/dispatch and during confirmation', async () => {
  const h=setup();
  h.relayState.latest = h.signed([['e',other]],clock-2);
  const plan = await h.prepare();
  assert.equal(plan.status,'prepared');
  if (plan.status !== 'prepared') return;
  const guard = h.mutations.bind(user,'generation','request',captureEventSnapshot(plan.event,user,[relay]))!;
  await assert.rejects(h.prepare(), /list-conflict/);
  h.relayState.latest = h.signed([['e',publicTarget]],clock-1);
  await assert.rejects(guard.revalidate(signal(),active), /list-conflict/);
  await assert.rejects(guard.confirm(h.sign(plan.event).id,signal(),active), /list-conflict/);
  guard.release();
  const rebased = await h.prepare();
  assert.equal(rebased.status,'prepared');
  if (rebased.status !== 'prepared') return;
  assert.deepEqual(JSON.parse(nip44.decrypt(rebased.event.content,conversation)), [['e',publicTarget],['e',target]]);
});

test('only explicitly private event bookmarks and bounded exact references are accepted', () => {
  const message = {type:'lists.add',id:'test',list:{kind:10003},
    items:[{itemType:'event',value:target,visibility:'private'}],options:{create:true}};
  assert.deepEqual(parseBookmarkMutation(message),add);
  assert.deepEqual(parseBookmarkMutation({...message,list:{...message.list,type:'bookmarks'}}), {error:'invalid-list-ref'});
  assert.deepEqual(parseBookmarkMutation({...message,items:[{itemType:'event',value:target}]}), {error:'unsupported-item'});
  assert.deepEqual(parseBookmarkMutation({...message,items:[{...message.items[0],value:'invalid'}]}), {error:'invalid-item'});
});

test('LISTS member operations bind the exact address and never infer permission to remove private data', () => {
  const item = {itemType:'pubkey',value:target};
  const raw = {type:'lists.add',id:'pub',list:{type:'follow-sets',identifier:'team'},items:[item]};
  assert.deepEqual(parseBookmarkMutation(raw), {action:'add',create:false,items:[target],members:{kind:30000,identifier:'team'}});
  assert.deepEqual(parseBookmarkMutation({...raw,type:'lists.remove'}), {error:'unsupported-item'});
  for (const list of [{kind:39089},{kind:10000,identifier:'team'},{kind:30000,type:'follow-sets',identifier:'team'}]) {
    assert.deepEqual(parseBookmarkMutation({...raw,list}),{error:'invalid-list-ref'});
  }
  assert.deepEqual(parseBookmarkMutation({...raw,items:[{...item,visibility:'private'}]}),{error:'unsupported-item'});
});
for (const kind of [10000,30000,39089]) test('verified member changes preserve unrelated and encrypted data for '+kind,async () => {
  const h=setup();
  const members=kind===10000 ? {kind} : {kind,identifier:'team'};
  const content=nip44.encrypt(JSON.stringify([['p',other]]),conversation);
  const tags=[...(kind===10000 ? [] : [['d','team']]),['p',other,'wss://relay.example/','petname'],['client','keep']];
  const original=h.sign({kind,content,tags,created_at:clock-3});
  h.relayState.latest=original;
  const plan=await h.prepare({...add,members});
  assert.equal(plan.status,'prepared');
  if (plan.status!=='prepared') return;
  assert.deepEqual(plan.event.tags,[...tags,['p',target]]);
  assert.equal(plan.event.content,content);
  assert.equal(h.relayState.encryptions,0);
  const guard=h.mutations.bind(user,'generation','request',captureEventSnapshot(plan.event,user,[relay]))!;
  assert.deepEqual(guard.members,members);
  await guard.revalidate(signal(),active);
  h.relayState.latest=h.sign({...plan.event,created_at:clock-1});
  await assert.rejects(guard.revalidate(signal(),active),/list-conflict/);
  await guard.confirm(h.relayState.latest.id,signal(),active);
  guard.release();
  const removed=await h.prepare({...remove,members});
  assert.equal(removed.status,'prepared');
  if (removed.status!=='prepared') return;
  assert.deepEqual(removed.event.tags,tags);
  assert.equal(removed.event.content,content);
});
test('refuse incomplete reads, ambiguous addresses and opaque unrecognized contents',async () => {
  const h=setup(), members={kind:30000,identifier:'team'};
  h.relayState.incomplete=true;
  await assert.rejects(h.prepare({...add,members}),/list-unavailable/);
  h.relayState.incomplete=false;
  h.relayState.also=h.sign({kind:30000,content:'',created_at:clock-1,tags:[['d','team'],['p',other]]});
  h.relayState.latest=h.sign({kind:30000,content:'',created_at:clock-1,tags:[['d','team']]});
  await assert.rejects(h.prepare({...add,members}),/list-unavailable/);
  h.relayState.also=null;
  h.relayState.latest=h.sign({kind:30000,content:'',created_at:clock-1,tags:[['d','team'],['d','other']]});
  await assert.rejects(h.prepare({...add,members}),/list-unavailable/);
  h.relayState.latest=h.sign({kind:30000,content:'unknown',created_at:clock-1,tags:[['d','team']]});
  await assert.rejects(h.prepare({...add,members}),/private-items-unsupported/);
});

test('new public packs review a bounded title and refuse to overwrite a concurrent creation',async () => {
  const raw={type:'lists.add',list:{kind:39089,identifier:'team'},items:[{itemType:'pubkey',value:target}]};
  const options={create:true,title:' Team '};
  const request=parseBookmarkMutation({...raw,options});
  assert.ok(!('error' in request));
  const h=setup(), plan=await h.prepare(request);
  assert.ok(plan.status==='prepared');
  assert.deepEqual(plan.event.tags,[['d','team'],['title','Team'],['p',target]]);
  const guard=h.mutations.bind(user,'generation','request',captureEventSnapshot(plan.event,user,[relay]))!;
  assert.equal(guard.title,'Team');
  h.relayState.latest=h.sign({...plan.event,created_at:clock-1});
  await assert.rejects(guard.revalidate(signal(),active), /list-conflict/);
  guard.release();
  await assert.rejects(h.prepare(request), /list-conflict/);
  for (const title of ['', 'Bad\nTitle', 'é'.repeat(129)]) {
    assert.deepEqual(parseBookmarkMutation({...raw,options:{create:true,title}}),{error:'unsupported'});
  }
  assert.deepEqual(parseBookmarkMutation({...raw,list:{kind:10000},options}),{error:'unsupported'});
});
