import assert from 'node:assert/strict';
import test from 'node:test';
import {nip44} from 'nostr-tools';
import {finalizeEvent, getPublicKey, type NostrEvent} from 'nostr-tools/pure';
import {createBookmarkSource, type BookmarkCryptography} from '../../src/lists/bookmarks.ts';
import {createIdentityDataService} from '../../src/identity/identity-service.ts';
import {parseCapabilityRequest, type NativeRegistration} from '../../src/runtime/capability-protocol.ts';
import type {RelayQueryService} from '../../src/network/native-relay-query.ts';
import type {IdentityCache} from '../../src/identity/identity-cache.ts';

const key = new Uint8Array(32).fill(37);
const user = getPublicKey(key);
const saved = 'ab'.repeat(32), publicReference = 'cd'.repeat(32);
const conversation = nip44.getConversationKey(key, user);
const registration: NativeRegistration = {
  user, publisher: 'a'.repeat(64), version: 'b'.repeat(64), appId: 'fixture',
  generation: 'generation', sessionId: 'session', instanceId: 'instance',
  epoch: 1, fixture: 'published', domains: ['identity'], dataAccessProfile:'reviewed-data-v1',
};
const event = (content: string, created_at = 4) => finalizeEvent({
  kind: 10003, tags: [['e', publicReference], ['client', 'other app']], content, created_at,
}, key);
const signed = event(nip44.encrypt(JSON.stringify([['e', saved, 'wss://relay.example.net'], ['client', 'other app']]), conversation));
const request = {type: 'identity.getList', id: 'read', listType: 'bookmarks', visibility: 'private'} as const;

function ports(events: readonly NostrEvent[], options: {supported?: boolean; incomplete?: boolean} = {}) {
  const calls = {query: 0, decrypt: 0};
  const queries: RelayQueryService = {
    async query() { throw Error('Unbounded public query'); },
    async queryDetailed(filters, _signal, active, settings) {
      active();
      assert.deepEqual(filters, [{kinds:[10003], authors: [user], limit: 4}]);
      assert.equal(settings?.completeRelays, true);
      calls.query++;
      return {events: events.map(event => ({event: JSON.parse(JSON.stringify(event)) as NostrEvent})), incomplete: options.incomplete ?? false};
    },
  };
  const crypto: BookmarkCryptography = {
    async supported(owner) { return options.supported !== false && owner === user; },
    async decrypt(owner, value, active) {
      active();
      assert.equal(owner, user);
      calls.decrypt++;
      return nip44.decrypt(value.content, conversation);
    },
    async encrypt() { throw Error('A read never encrypts'); },
  };
  return {crypto, calls, queries};
}

test('the SDK selector and wire visibility produce the same scoped request', () => {
  assert.deepEqual(parseCapabilityRequest({type: request.type, id: request.id, listType: 'bookmarks.private.v1'}), request);
});

test('private bookmarks are selected from the latest verified owner event and contain only decrypted references', async () => {
  const {crypto, queries, calls} = ports([event('', 2), signed]);
  const bookmarks = createBookmarkSource(queries, crypto);
  assert.deepEqual(await bookmarks.read(user, new AbortController().signal, () => {}), [saved]);
  assert.deepEqual(calls, {query: 1, decrypt: 1});
  assert.ok(!JSON.stringify(signed).includes(saved));
});

test('complete empty, unsupported signer, incomplete read and decrypt failure stay distinct', async () => {
  const read = (events: readonly NostrEvent[], options?: Parameters<typeof ports>[1]) => {
    const {crypto, queries} = ports(events, options);
    return createBookmarkSource(queries, crypto).read(user, new AbortController().signal, () => {});
  };
  assert.deepEqual(await read([]), []);
  await assert.rejects(read([], {supported: false}), /unsupported by the selected signer/);
  await assert.rejects(read([], {incomplete: true}), /unavailable/);
  await assert.rejects(read([event('altered ciphertext')]), /could not be decrypted/);
  await assert.rejects(read([event('legacy?iv=fixture')]), /legacy private bookmarks/);
});

test('consent and current identity are required before bookmark access and rechecked before delivery', async () => {
  const {crypto, queries, calls} = ports([signed]);
  const bookmarks = createBookmarkSource(queries, crypto);
  const cache: IdentityCache = {
    async read() { throw Error('Private plaintext cannot be cached'); },
    async write() { throw Error('Private plaintext cannot be cached'); },
    async close() {},
  };
  let allow = false, connected = true;
  const service = createIdentityDataService(cache, queries, Date.now, {
    async authorize(owner, _signal, active, _onRevoke, scope) {
      assert.equal(owner, registration);
      assert.equal(scope, 'private-bookmarks');
      active();
      if (!allow) throw Error('Consent denied');
      return () => { if (!connected) throw Error('Account changed'); };
    },
  }, () => connected ? user : '', bookmarks);
  const read = () => service.read(request, registration, new AbortController().signal, () => {});
  assert.ok((await read()).error);
  assert.deepEqual(calls, {query: 0, decrypt: 0});
  allow = true;
  assert.deepEqual(await read(), {type: 'identity.getList.result', id: 'read', entries: [saved]});
  connected = false;
  assert.match(String((await read()).error), /disconnected/);
});

test('foreign or changed signed inputs fail without reaching native decrypt', async () => {
  const other = new Uint8Array(32).fill(38);
  const foreign = finalizeEvent({kind: 10003, tags: [], content: signed.content, created_at: 5}, other);
  for (const source of [foreign, {...signed, content:'changed'}]) {
    const {crypto, queries, calls} = ports([source]);
    await assert.rejects(createBookmarkSource(queries, crypto).read(user, new AbortController().signal, () => {}));
    assert.equal(calls.decrypt, 0);
  }
});
