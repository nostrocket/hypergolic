import assert from 'node:assert/strict';
import test from 'node:test';
import {nip04, nip44} from 'nostr-tools';
import {finalizeEvent, getEventHash, getPublicKey, verifyEvent} from 'nostr-tools/pure';
import {captureDirectPublish, DIRECT_OPERATION, DIRECT_PROJECTION, projectVerifiedDirect} from '../../src/relay/direct-contract.ts';
import {createDirectPublications} from '../../src/relay/direct-publication.ts';
import {createDirectReceiver, queryDirectMessages} from '../../src/relay/direct-receive.ts';
import {parseRelayQuery, type QueryFilter} from '../../src/network/relay-query-contract.ts';
import {createCapabilityBroker, type NativeCapabilityPort} from '../../src/runtime/capability-broker.ts';
import type {ShellDatabase} from '../../src/storage/database.ts';
import {parseRelaySubscribe} from '../../src/network/relay-subscription-contract.ts';
import type {NativeRegistration} from '../../src/runtime/capability-protocol.ts';
import type {OutboxReadService} from '../../src/outbox/read-service.ts';

const firstKey = new Uint8Array(32).fill(13), secondKey = new Uint8Array(32).fill(19);
const first = getPublicKey(firstKey), second = getPublicKey(secondKey);
const signal = new AbortController().signal;
const relay = 'wss://relay.example.net/';
const message = 'Message to the selected recipient.';
const owner: NativeRegistration = {fixture:'published',user:first,publisher:'a'.repeat(64),appId:'fixture',
  instanceId:'instance',sessionId:'session',generation:'generation',version:'b'.repeat(64),epoch:1,domains:['relay'],dataAccessProfile:'reviewed-data-v1'};
const recipient = {...owner, user:second};
const raw = {type:DIRECT_OPERATION,id:'read1',recipient:second,event:{kind:4,created_at:12,content:message,tags:[]}};
const outbox: OutboxReadService = {
  async query() { throw Error('unexpected generic query'); },
  async resolveRelays(input, user) {
    assert.equal(user, first);
    assert.deepEqual(input, {type:'outbox.resolveRelays',id:raw.id,target:{authors:[second],direction:'write'}});
    return {relays:[relay],source:'nip65',missingAuthors:[],incomplete:false};
  },
};
const encryption = {
  async supported(user: string) { return user === first; },
  async encrypt(_user: string, peer: string, text: string, scheme: 'nip04' | 'nip44') {
    return scheme === 'nip04' ? nip04.encrypt(firstKey, peer, text) : nip44.encrypt(text, nip44.getConversationKey(firstKey, peer));
  },
};

for (const scheme of ['nip04','nip44'] as const) test(`${scheme} retains a single reviewed recipient and a verifiable original event`, async () => {
  const publications = createDirectPublications(encryption,outbox);
  const request = captureDirectPublish({...raw,encryption:scheme},first);
  const sealed = await publications.prepare(owner,request,signal,()=>{});
  assert.deepEqual(sealed.tags, [['p',second]]);
  assert.ok(!sealed.content.includes(message));
  assert.equal(publications.bind({...owner,publisher:'c'.repeat(64)},raw.id,sealed),null);
  const review = publications.bind(owner,raw.id,sealed)!;
  assert.equal(review.plaintext,message);
  assert.deepEqual(review.event.destinations,[relay]);
  assert.equal(publications.bind(owner,raw.id,sealed),null);

  const ciphertext = JSON.parse(JSON.stringify(finalizeEvent({...sealed,tags:sealed.tags.map(tag=>[...tag])},firstKey)));
  let drafts = 0, allowed = true, retire = () => {};
  const receive = createDirectReceiver({
    async supported(user) { return user === first || user === second; },
    async decrypt(user, event) {
      assert.equal(user,second);
      assert.ok(verifyEvent(event));
      drafts++;
      return scheme === 'nip04' ? nip04.decrypt(secondKey,first,event.content) :
        nip44.decrypt(event.content,nip44.getConversationKey(secondKey,first));
    },
  }, {
    async authorize(_owner,_signal,active,revoke,scope) {
      active();
      assert.equal(scope,'relay-direct');
      retire=revoke!;
      return () => { if (!allowed) throw Error('access revoked'); };
    },
  });
  const controller = new AbortController();
  const receiver = await receive(recipient,controller.signal,()=>{},()=>controller.abort());
  const opened = await receiver.open(ciphertext);
  assert.deepEqual(opened,{recipient:second,plaintext:message});
  const result = projectVerifiedDirect(ciphertext,message,second);
  assert.equal(result.projection,DIRECT_PROJECTION);
  assert.equal(result.encryption,scheme);
  assert.equal(result.event.content,message);
  assert.notEqual(getEventHash(result.event),result.event.id);
  const revokeRecipient = retire;
  const wrongRecipient = await receive(owner,signal,()=>{},()=>{});
  assert.equal(await wrongRecipient.open(ciphertext),null);
  assert.equal(drafts,1);
  assert.ok(verifyEvent(ciphertext));
  assert.equal('signedEvent' in result,false);
  assert.ok(!JSON.stringify(result).includes(ciphertext.content));
  allowed=false;
  await assert.rejects(receiver.open(ciphertext),/revoked/);
  revokeRecipient();
  assert.equal(controller.signal.aborted,true);
  await assert.rejects(receiver.open(ciphertext),/closed/);
});

test('the generic RELAY path rejects kind 4 and direct use rejects mixed filters, unsupported signers and altered recipients', async () => {
  const subscribe = {type:'relay.subscribe',id:'id',subId:'id',filters:[{kinds:[4]}]};
  assert.throws(() => parseRelaySubscribe(subscribe), /encrypted/);
  assert.throws(() => parseRelaySubscribe({...subscribe,direct:true,filters:[{kinds:[4,1]}]},'relay',true));
  assert.equal(parseRelaySubscribe({...subscribe,direct:true},'relay',true).direct,true);
  assert.throws(() => captureDirectPublish({...raw,event:{...raw.event,tags:[['p',first]]}},first),/recipient/);
  const publications = createDirectPublications(encryption,outbox);
  await assert.rejects(publications.prepare(recipient,captureDirectPublish({...raw,recipient:first},second),signal,()=>{}),/cannot encrypt/);
  const receive = createDirectReceiver({async supported() { return false; },async decrypt() { throw Error('unexpected'); }},undefined);
  await assert.rejects(receive(recipient,signal,()=>{},()=>{}),/cannot decrypt/);
});

test('binding rejects a changed template and this discards its one-use review', async () => {
  const publications = createDirectPublications(encryption,outbox);
  const sealed = await publications.prepare(owner,captureDirectPublish(raw,first),signal,()=>{});
  assert.equal(publications.bind(owner,raw.id,{...sealed,created_at:13}),null);
  assert.equal(publications.bind(owner,raw.id,sealed),null);
});

test('revoking the direct-message grant during decryption discards the result', async () => {
  const event = finalizeEvent({kind:4,created_at:12,content:nip44.encrypt(message,nip44.getConversationKey(firstKey,second)),
    tags:[['p',second]]},firstKey);
  let finish!: (value: string) => void;
  const plaintext = new Promise<string>(resolve => { finish = resolve; });
  const controller = new AbortController();
  let retraction = () => {};
  const receive = createDirectReceiver({
    async supported() { return true; },
    decrypt() { return plaintext; },
  }, {
    async authorize(_owner,_signal,_active,revoke) {
      retraction = revoke!;
      return () => {};
    },
  });
  const receiver = await receive(recipient,controller.signal,()=>{},()=>controller.abort());
  const opening = receiver.open(event);
  const discarded = assert.rejects(opening,/closed/);
  retraction();
  finish(message);
  await discarded;
});

test('kind 4 query requires the reviewed grant and separate consent, then constrains the native relay filters to the selected recipient', async () => {
  const event = finalizeEvent({kind:4,created_at:12,content:nip44.encrypt(message,nip44.getConversationKey(firstKey,second)),
    tags:[['p',second]]},firstKey);
  let consent = false, supported = true;
  const reads: (readonly QueryFilter[])[] = [];
  const queries = {async query(filters:readonly QueryFilter[], _signal:AbortSignal, active:()=>void, publicOnly?:boolean) {
    active();assert.equal(publicOnly,false);reads.push(filters);
    return [{event:JSON.parse(JSON.stringify(event))}];
  }};
  const receiver = createDirectReceiver({
    async supported() { return supported; },
    async decrypt(_user, signed) { assert.ok(verifyEvent({...signed})); return message; },
  }, {
    async authorize(_owner,_signal,active,_revoke,scope) {
      active();assert.equal(scope,'relay-direct');
      if (!consent) throw Error('Denied');
      return () => {};
    },
  });
  const request = {type:'relay.queryDirect',id:'read',filters:[{kinds:[4],limit:1}]};
  function brokerFor(registration:NativeRegistration, input:unknown) {
    let result:unknown;
    const native:NativeCapabilityPort={take:()=>JSON.stringify({registration,request:JSON.stringify(input)}),
      isActive:()=>true, finish(_token,response){result=response === null ? null : JSON.parse(response);}};
    const broker=createCapabilityBroker({} as ShellDatabase,native,{registration,directReceiver:receiver,assertActive(){}}, {queries});
    return broker.dispatch('read-token').then(()=>{broker.revoke();return result as Record<string,unknown>;});
  }
  assert.throws(()=>parseRelayQuery({...request,type:'relay.query'}),/encrypted queries unsupported/);
  const {dataAccessProfile,...old} = recipient;
  assert.match(String((await brokerFor(old,request)).error),/unavailable/);
  assert.match(String((await brokerFor(recipient,request)).error),/unavailable/);
  consent = true;
  supported = false;
  assert.match(String((await brokerFor(recipient,request)).error),/unavailable/);
  supported = true;
  assert.match(String((await brokerFor(recipient,{...request,filters:[{kinds:[4],'#p':[first]}]})).error),/unavailable/);
  assert.deepEqual(reads,[]);
  const result=await brokerFor(recipient,request);
  assert.deepEqual(reads,[[{kinds:[4],limit:1,'#p':[second]}]]);
  assert.equal(result.type,'relay.queryDirect.result');
  assert.deepEqual(result.events,[{event:JSON.parse(JSON.stringify(event)),direct:{recipient:second,plaintext:message}}]);
});

test('revocation during an encrypted query stops it before decrypting or returning any result', async () => {
  let revoke!: () => void;
  let unblock!: () => void;
  let started!: () => void;
  const waiting = new Promise<void>(resolve => { started = resolve; });
  const blocked = new Promise<void>(resolve => { unblock = resolve; });
  const receive=createDirectReceiver({
    async supported() { return true; },
    async decrypt() { assert.fail('scope was revoked'); },
  }, {
    async authorize(_owner,_signal,_active,onRevoke) {
      revoke = onRevoke!;
      return () => {};
    },
  });
  const pending=queryDirectMessages(recipient,[{kinds:[4]}],{
    async query(_filters,sig) {
      started();
      await blocked;
      assert.equal(sig.aborted,true);
      return [];
    },
  },receive,signal,()=>{},()=>true);
  const rejected=assert.rejects(pending,/closed/);
  await waiting;
  revoke();
  unblock();
  await rejected;
});

test('an encrypted query keeps signer reads sequential and rechecks earlier authors before delivery', async () => {
  const laterKey = new Uint8Array(32).fill(23);
  const laterAuthor = getPublicKey(laterKey);
  const rows = [firstKey, laterKey, laterKey].map((key, index) => {
    const event = finalizeEvent({
      kind: 4,
      created_at: 15 - index,
      content: nip44.encrypt(`message ${index}`, nip44.getConversationKey(key, second)),
      tags: [['p', second]],
    }, key);
    return {event: JSON.parse(JSON.stringify(event)) as typeof event};
  });
  let startSecond!: () => void;
  let resumeSecond!: () => void;
  const secondStarted = new Promise<void>(resolve => { startSecond = resolve; });
  const secondHeld = new Promise<void>(resolve => { resumeSecond = resolve; });
  const decryptions: string[] = [];
  const blocked = new Set<string>();
  const receive = createDirectReceiver({
    async supported() { return true; },
    async decrypt(_user, event) {
      decryptions.push(event.id);
      if (event.id === rows[1]!.event.id) {
        startSecond();
        await secondHeld;
      }
      return nip44.decrypt(event.content, nip44.getConversationKey(secondKey, event.pubkey));
    },
  }, {async authorize() { return () => {}; }});
  const pending = queryDirectMessages(recipient, [{kinds: [4]}], {async query() { return rows; }},
    receive, signal, () => {}, author => !blocked.has(author));
  await secondStarted;
  try {
    assert.deepEqual(decryptions, rows.slice(0, 2).map(({event}) => event.id));
    blocked.add(first);
  } finally {
    resumeSecond();
  }
  const delivered = await pending;
  assert.deepEqual(decryptions, rows.map(({event}) => event.id));
  assert.deepEqual(delivered.map(({event}) => event.pubkey), [laterAuthor, laterAuthor]);
  assert.deepEqual(delivered.map(({direct}) => direct.plaintext), ['message 1', 'message 2']);
});
