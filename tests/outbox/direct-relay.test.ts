import assert from 'node:assert/strict';
import test from 'node:test';
import {nip04, nip44} from 'nostr-tools';
import {finalizeEvent, getEventHash, getPublicKey, verifyEvent} from 'nostr-tools/pure';
import {captureDirectPublish, DIRECT_OPERATION, DIRECT_PROJECTION, projectVerifiedDirect} from '../../src/relay/direct-contract.ts';
import {createDirectPublications} from '../../src/relay/direct-publication.ts';
import {createDirectReceiver} from '../../src/relay/direct-receive.ts';
import {parseRelaySubscribe} from '../../src/network/relay-subscription-contract.ts';
import type {NativeRegistration} from '../../src/runtime/capability-protocol.ts';
import type {OutboxReadService} from '../../src/outbox/read-service.ts';

const firstKey = new Uint8Array(32).fill(13), secondKey = new Uint8Array(32).fill(19);
const first = getPublicKey(firstKey), second = getPublicKey(secondKey);
const signal = new AbortController().signal;
const relay = 'wss://relay.example.net/';
const message = 'Message to the selected recipient.';
const owner: NativeRegistration = {fixture:'published',user:first,publisher:'a'.repeat(64),appId:'fixture',
  instanceId:'instance',sessionId:'session',generation:'generation',version:'b'.repeat(64),epoch:1,domains:['relay']};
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
  assert.ok(verifyEvent(result.signedEvent));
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
