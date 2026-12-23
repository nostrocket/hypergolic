import assert from 'node:assert/strict';
import test from 'node:test';
import {createHardBlocks, reconcileHardBlocks} from '../../src/identity/hard-blocks.ts';
import {createIdentityDataService} from '../../src/identity/identity-service.ts';
import type {IdentitySession} from '../../src/security/identity-transition.ts';
import {createStreamDeliveryQueue, type NativeRelaySubscriptionPort} from '../../src/runtime/relay-subscription-broker.ts';
import type {NativeRegistration} from '../../src/runtime/capability-protocol.ts';

const user = 'ab'.repeat(32), other = 'cd'.repeat(32), author = 'ef'.repeat(32);
type BlockOwner = Pick<IdentitySession,'epoch'|'vault'>;
const first:BlockOwner = {epoch: 1, vault: {revision:1,pendingDeletion:null,vaultId: 'fixture-vault', selectedPubkey: user, identities: [
  {pubkey: user, addedAt: 1, origin:'public', status:'active'}, {pubkey: other, addedAt: 2, origin:'public', status:'active'},
]}};
const alternate:BlockOwner = {epoch: 2, vault: {...first.vault, selectedPubkey: other}};
const registration: NativeRegistration = {
  user, publisher: 'a'.repeat(64), version: 'b'.repeat(64), appId: 'fixture',
  generation: 'generation', sessionId: 'session', instanceId: 'instance',
  epoch: 1, fixture: 'published', domains: ['identity'], dataAccessProfile:'reviewed-data-v1',
};
const cachePort = {
  async read() { throw Error('Hard blocks cannot enter the public profile cache'); },
  async write() { throw Error('Hard blocks cannot enter the public profile cache'); },
  async close() {},
};

function fixture() {
  let chosen: BlockOwner | null = first;
  const rows = new Map<string, string>();
  const store = {
    getItemSync(key: string) { return rows.get(key) ?? null; },
    setItemSync(key: string, value: string) { rows.set(key, value); },
    getAllKeysSync() { return [...rows.keys()]; },
    removeItemSync(key: string) { return rows.delete(key); },
  };
  function reopen() { return createHardBlocks(store, () => chosen); }
  return {store, blocks: reopen(), reopen, select(session: BlockOwner | null) { chosen = session; }};
}

test('persists hard blocks for one saved identity and erases its row when that identity is removed', () => {
  const {store, blocks, reopen, select} = fixture();
  blocks.update(first, author, true);
  assert.deepEqual(reopen().getSnapshot(), [author]);
  assert.equal(blocks.allows(user, author), false);
  select(alternate);
  assert.deepEqual(blocks.getSnapshot(), []);
  assert.equal(blocks.allows(other, author), true);
  assert.equal(blocks.allows(user, author), false);
  assert.throws(() => blocks.update(first, author, false), /Identity changed/);
  assert.throws(() => blocks.update(alternate, other, true), /different identity/);
  select(first);
  blocks.update(first, author, false);
  assert.equal(blocks.allows(user, author), true);
  blocks.update(first, author, true);
  reconcileHardBlocks(store, {...alternate.vault, identities: [alternate.vault.identities[1]!]});
  assert.deepEqual(store.getAllKeysSync(), []);
});

test('requires the dedicated block-list approval before returning locally entered public keys', async () => {
  const {blocks} = fixture();
  blocks.update(first, author, true);
  let allow = false;
  const identity = createIdentityDataService(cachePort, {
    async query() { throw Error('Block reads cannot query relays'); },
  }, Date.now, {
    async authorize(owner, _signal, active, _revoke, scope) {
      active();
      assert.equal(owner, registration);
      assert.equal(scope, 'blocks');
      if (!allow) throw Error('Denied');
      return () => {};
    },
  }, () => user, undefined, blocks);
  const request = {type: 'identity.getBlocked', id: 'read'} as const;
  const read = () => identity.read(request, registration, new AbortController().signal, () => {});
  assert.ok((await read()).error);
  allow = true;
  assert.deepEqual(await read(), {type: 'identity.getBlocked.result', id: 'read', pubkeys: [author]});
});

test('drops an event already in a backpressured delivery queue when its author is blocked', () => {
  const {blocks} = fixture();
  const delivered: unknown[] = [];
  let ready = false;
  const native: NativeRelaySubscriptionPort = {
    take() { return null; }, accept() { return true; }, isActive() { return true; },
    mayDeliver() { return true; }, canSend() { return ready; }, close() {},
    send(_token, message) { delivered.push(JSON.parse(message)); return true; },
  };
  const queue = createStreamDeliveryQueue(native, 'token', 'sub', 'relay', () => {}, () => {}, () => {}, pubkey => blocks.allows(user, pubkey));
  const event = {type: 'relay.event', subId: 'sub', result: {event: {pubkey: author}}};
  queue.send(event);
  blocks.update(first, author, true);
  ready = true;
  queue.drain();
  queue.send(event);
  assert.deepEqual(delivered, []);
  blocks.update(first, author, false);
  queue.send(event);
  assert.deepEqual(delivered, [event]);
});

test('an identity restored after vault damage keeps its blocks', () => {
  const {blocks, store} = fixture();
  blocks.update(first, author, true);
  const vault = {...first.vault, vaultId: 'restored-vault', identities: [{...first.vault.identities[0], addedAt: 9}]};
  reconcileHardBlocks(store, vault, true);
  const session: BlockOwner = {epoch: 3, vault};
  assert.deepEqual(createHardBlocks(store, () => session).read(user), [author]);
  assert.equal(store.getAllKeysSync().length, 1);
});
