import assert from 'node:assert/strict';
import test from 'node:test';
import {nip44} from 'nostr-tools';
import {finalizeEvent, getPublicKey} from 'nostr-tools/pure';
import {createIdentityDataService} from '../../src/identity/identity-service.ts';
import {IdentityDataError} from '../../src/identity/identity-contract.ts';
import {parseCapabilityRequest, type NativeRegistration} from '../../src/runtime/capability-protocol.ts';
import type {RelayQueryService} from '../../src/network/native-relay-query.ts';
import type {IdentityCache} from '../../src/identity/identity-cache.ts';

const key = new Uint8Array(32).fill(37);
const user = getPublicKey(key);
const publicReference = 'cd'.repeat(32), privateReference = 'ab'.repeat(32);
const publicAddress = `30023:${user}:article`;
const registration: NativeRegistration = {
  user, publisher: 'a'.repeat(64), version: 'b'.repeat(64), appId: 'fixture',
  generation: 'generation', sessionId: 'session', instanceId: 'instance',
  epoch: 1, fixture: 'published', domains: ['identity'], dataAccessProfile: 'reviewed-data-v1',
};
const signed = finalizeEvent({
  kind: 10003, tags: [['e', publicReference], ['a', publicAddress]], created_at: 4,
  content: nip44.encrypt(JSON.stringify([['e', privateReference]]), nip44.getConversationKey(key, user)),
}, key);
const request = {type: 'identity.getList', id: 'read', listType: 'bookmarks'} as const;
const formerCategory = {...request, listType: 'bookmarks.private.v1'};

test('IDENTITY.getList accepts only the standard request fields', () => {
  assert.deepEqual(parseCapabilityRequest(request), request);
  assert.deepEqual(parseCapabilityRequest(formerCategory), formerCategory);
  for (const visibility of ['private', 'public']) {
    assert.throws(() => parseCapabilityRequest({...request, visibility}));
  }
});

test('approved bookmarks expose only public tags and the former private category acquires no read authority', async () => {
  const calls = {authorize: 0, cacheRead: 0, query: 0, cacheWrite: 0};
  const queries: RelayQueryService = {
    async query(filters) {
      calls.query++;
      assert.deepEqual(filters, [{kinds: [10003], authors: [user], limit: 4}]);
      return [{event: JSON.parse(JSON.stringify(signed))}];
    },
  };
  const cache: IdentityCache = {
    async read() {calls.cacheRead++; return null;},
    async write(_user, category, record) {
      calls.cacheWrite++;
      assert.equal(category, 'bookmarks');
      assert.equal(record.events[0]?.content, signed.content);
      assert.ok(!JSON.stringify(record).includes(privateReference));
    },
    async close() {},
  };
  let allow = false;
  const service = createIdentityDataService(cache, queries, Date.now, {
    async authorize(owner, _signal, active, _onRevoke, scope) {
      calls.authorize++;
      assert.equal(owner, registration);
      assert.equal(scope, undefined);
      active();
      if (!allow) throw new IdentityDataError('public list access denied');
      return () => {};
    },
  }, () => user);
  const read = (message: typeof request | typeof formerCategory) =>
    service.read(message, registration, new AbortController().signal, () => {});
  const empty = {type: 'identity.getList.result', id: request.id, entries: []};
  assert.deepEqual(await read(formerCategory), {...empty, error: 'identity list type unsupported'});
  assert.deepEqual(calls, {authorize: 0, cacheRead: 0, query: 0, cacheWrite: 0});
  assert.deepEqual(await read(request), {...empty, error: 'public list access denied'});
  assert.deepEqual(calls, {authorize: 1, cacheRead: 0, query: 0, cacheWrite: 0});
  allow = true;
  assert.deepEqual(await read(request), {...empty, entries: [publicReference, publicAddress]});
  assert.deepEqual(calls, {authorize: 2, cacheRead: 1, query: 1, cacheWrite: 1});
});
