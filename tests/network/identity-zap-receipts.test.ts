import assert from 'node:assert/strict';
import test from 'node:test';
import {sha256} from '@noble/hashes/sha2.js';
import {bech32} from '@scure/base';
import {finalizeEvent, getPublicKey, type NostrEvent} from 'nostr-tools/pure';
import {createIdentityDataService} from '../../src/identity/identity-service.ts';
import {createZapReceiptReader} from '../../src/identity/zap-receipts.ts';
import type {RelayQueryService} from '../../src/network/native-relay-query.ts';
import type {NativeRegistration} from '../../src/runtime/capability-protocol.ts';

const key = new Uint8Array(32).fill(7), wallet = new Uint8Array(32).fill(8), sender = new Uint8Array(32).fill(9);
const user = getPublicKey(key), walletKey = getPublicKey(wallet), senderKey = getPublicKey(sender);
const endpoint = 'https://wallet.example.net/.well-known/lnurlp/ada';
const profile = finalizeEvent({kind: 0, created_at: 2, tags: [], content: '{"lud16":"ada@wallet.example.net"}'}, key);
const signal = new AbortController().signal;
const request = {type: 'identity.getZaps', id: 'read'} as const;
const registration: NativeRegistration = {
  user, publisher: 'a'.repeat(64), version: 'b'.repeat(64), appId: 'fixture',
  generation: 'generation', sessionId: 'session', instanceId: 'instance',
  epoch: 1, fixture: 'published', domains: ['identity'], dataAccessProfile:'reviewed-data-v1',
};

function receipt(options: {amount?: string; anonymous?: boolean; target?: string; receiptTarget?: string; other?: boolean; invalidHash?: boolean} = {}) {
  const tags = [['p', user], ['amount', options.amount ?? '1000']];
  if (options.target) tags.push(['e', options.target]);
  if (options.anonymous) tags.push(['anon', '']);
  const zap = finalizeEvent({kind: 9734, tags, created_at: 4, content: 'A public message'}, sender);
  const description = JSON.stringify(zap);
  const hashWords = bech32.toWords(sha256(new TextEncoder().encode(options.invalidHash ? 'different' : description)));
  const fields = ['qpzry9x8gf2tvdw0s3jn54khce6mua7l'.indexOf('h'), 1, 20, ...hashWords];
  // This synthetic BOLT11 fixture exercises checksum, tagged fields and exact amount binding.
  const bolt11 = bech32.encode('lnbc10n', [...Array<number>(7).fill(0), ...fields, ...Array<number>(104).fill(0)], 4096);
  return finalizeEvent({kind: 9735, tags: [['p', user], ['P', senderKey], ...(options.receiptTarget ? [['e',options.receiptTarget]] : []), ['description', description], ['bolt11', bolt11]],
    created_at: 5, content: ''}, options.other ? sender : wallet);
}

function ports(rows: NostrEvent[], incomplete = false) {
  const calls: string[] = [];
  const queries: RelayQueryService = {
    async query() { throw Error('Expected a bounded detailed query'); },
    async queryDetailed(filters, _signal, active, settings) {
      active();
      assert.equal(settings?.completeRelays, true);
      const profileLookup = Array.isArray(filters[0]?.kinds) && filters[0].kinds[0] === 0;
      calls.push(profileLookup ? 'profile' : 'receipts');
      assert.deepEqual(filters, profileLookup ? [{authors: [user], kinds: [0], limit: 4}] :
        [{authors: [walletKey], kinds: [9735], '#p': [user], limit: 16}]);
      return {events: (profileLookup ? [profile] : rows).map(event => ({event: JSON.parse(JSON.stringify(event))})), incomplete};
    },
  };
  const zaps = createZapReceiptReader(queries, async (url, init) => {
    calls.push('wallet');
    assert.equal(url, endpoint);
    assert.equal(init.credentials, 'omit');
    assert.equal(init.redirect, 'manual');
    return new Response(JSON.stringify({allowsNostr: true, nostrPubkey: walletKey}));
  });
  return {queries, zaps, calls};
}

test('projects a wallet-authored receipt after verifying its sender, target, invoice and amount', async () => {
  const valid = receipt();
  const {zaps, calls} = ports([valid, receipt({amount: '1001'}), receipt({invalidHash: true})]);
  assert.deepEqual(await zaps(user, signal, () => {}), [
    {eventId: valid.id, sender: senderKey, amount: 1000, content: 'A public message'},
  ]);
  assert.deepEqual(calls, ['profile', 'wallet', 'receipts']);
  await assert.rejects(ports([receipt({other: true})]).zaps(user, signal, () => {}), /invalid identity data/);
  await assert.rejects(ports([], true).zaps(user, signal, () => {}), /incomplete/);
});

test('anonymous receipts hide sender and message, verify the exact event and reject mismatched targets', async () => {
  const target = '1'.repeat(64);
  const note = receipt({anonymous: true, target, receiptTarget: target}), profileZap = receipt({anonymous: true});
  const result = await ports([note, profileZap, receipt({anonymous:true, target}),
    receipt({anonymous:true, invalidHash:true}), receipt({target:'bad',receiptTarget:'bad'}),
    receipt({target,receiptTarget:'2'.repeat(64)})]).zaps(user, signal, () => {});
  assert.deepEqual(result, [note, profileZap].map(row => ({eventId:row.id, sender:'anonymous', amount:1000})));
});

test('requires separate zap consent before any lookup and checks consent again before delivery', async () => {
  const {queries, zaps, calls} = ports([receipt()]);
  let approved = false, checks = 0;
  const service = createIdentityDataService({
    async read() { throw Error('Zap activity cannot enter the profile cache'); },
    async write() { throw Error('Zap activity cannot enter the profile cache'); },
    async close() {},
  }, queries, Date.now, {
    async authorize(owner, _signal, active, _revoke, scope) {
      active();
      assert.equal(owner, registration);
      assert.equal(scope, 'zaps');
      if (!approved) throw Error('Denied');
      return () => { checks++; };
    },
  }, () => user, zaps);
  assert.ok((await service.read(request, registration, signal, () => {})).error);
  assert.deepEqual(calls, []);
  approved = true;
  assert.equal((await service.read(request, registration, signal, () => {})).error, undefined);
  assert.ok(checks > 2);
});
