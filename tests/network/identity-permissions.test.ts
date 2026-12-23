import assert from 'node:assert/strict';
import test from 'node:test';
import {openIdentityListAccess, IDENTITY_PERMISSION_DATABASE, type IdentityListOwner} from '../../src/identity/identity-permissions.ts';
import {bindMessageAccessOwner} from '../../src/identity/message-access-owner.ts';
import type {NativeRegistration} from '../../src/runtime/capability-protocol.ts';
import {DiskSQLite, hex} from '../storage/harness.ts';
const registration: NativeRegistration = {user: hex(1), publisher: hex(2), appId: 'signed-app', version: hex(3), instanceId: 'one', sessionId: 'one', generation: 'generation', epoch: 0, fixture: 'published', domains: ['identity']};
const selected = {user: registration.user};
const signal = () => new AbortController().signal;
async function setup(t: {after(fn: () => void): void}) {
  const sqlite = new DiskSQLite(); t.after(() => sqlite.cleanup());
  const policy: IdentityListOwner[][] = [], current = {...selected};
  const native = {replace(owners: readonly IdentityListOwner[]) {policy.push([...owners]);}};
  const access = await openIdentityListAccess(sqlite, 'android', native, () => current.user);
  return {sqlite, policy, native, current, access};
}
const empty = () => {};
test('separate explicit approval persists the exact public user/publisher/app and cold restart remembers it across app versions', async t => {
  const {sqlite, policy, native, current, access} = await setup(t);
  const pending = access.authorize(registration, signal(), empty);
  const review = access.getSnapshot().review!; assert.deepEqual(review.owner, {user: hex(1), publisher: hex(2), appId: 'signed-app'});
  assert.deepEqual(policy.at(-1), []);
  await access.decide(review.id, 'always'); (await pending)(); assert.equal(access.getSnapshot().grants.length, 1);
  await access.close(); assert.deepEqual(policy.at(-1), []);
  const cold = await openIdentityListAccess(sqlite, 'android', native, () => current.user);
  (await cold.authorize({...registration, version: hex(9), generation: 'new-generation'}, signal(), empty))();
  assert.equal(cold.getSnapshot().review, null); assert.equal(policy.at(-1)!.length, 1);
});
test('denial and duplicate pending reads grant nothing; stale review IDs cannot approve another request', async t => {
  const {access, policy, sqlite} = await setup(t);
  const pending = access.authorize(registration, signal(), empty); const denied = assert.rejects(pending, /access denied/);
  await assert.rejects(access.authorize(registration, signal(), empty), /approval busy/);
  const id = access.getSnapshot().review!.id; await access.decide(id, 'decline'); await denied;
  await assert.rejects(access.decide(id, 'always'), /expired/); assert.deepEqual(policy.at(-1), []);
  assert.equal(sqlite.raw(IDENTITY_PERMISSION_DATABASE).prepare('SELECT count(*) AS n FROM identity_list_access').get()!.n, 0);
});
test('permission never crosses publisher, app or selected public user', async t => {
  const {access, current} = await setup(t);
  const approved = access.authorize(registration, signal(), empty); await access.decide(access.getSnapshot().review!.id, 'always'); (await approved)();
  for (const delta of [{publisher: hex(4)}, {appId: 'another-app'}]) {
    const pending = access.authorize({...registration, ...delta}, signal(), empty); const denied = assert.rejects(pending); assert.ok(access.getSnapshot().review); await access.decide(access.getSnapshot().review!.id, 'decline'); await denied;
  }
  current.user = hex(5);
  await assert.rejects(access.authorize(registration, signal(), empty), /owner changed/);
  const pending = access.authorize({...registration, user: current.user}, signal(), empty); const denied = assert.rejects(pending); await access.decide(access.getSnapshot().review!.id, 'decline'); await denied;
});
test('revocation immediately removes native permission and permanently invalidates old read guards, even after reapproval', async t => {
  const {access, policy, sqlite} = await setup(t);
  const pending = access.authorize(registration, signal(), empty); await access.decide(access.getSnapshot().review!.id, 'always'); const guard = await pending;
  const grant = access.getSnapshot().grants[0]!;
  sqlite.onStep = sql => {if (sql.startsWith('DELETE FROM identity_list_access')) {assert.deepEqual(policy.at(-1), []); assert.throws(guard, /revoked/);}};
  await access.revoke(grant); sqlite.onStep = undefined; assert.throws(guard, /revoked/);
  const again = access.authorize(registration, signal(), empty); await access.decide(access.getSnapshot().review!.id, 'always'); (await again)(); assert.throws(guard, /revoked/);
});
test('abort removes review before approval and can never store an allowance', async t => {
  const {access, sqlite} = await setup(t); const controller = new AbortController();
  const pending = access.authorize(registration, controller.signal, empty); const denied = assert.rejects(pending, /cancelled/); const id = access.getSnapshot().review!.id;
  controller.abort(); await denied; assert.equal(access.getSnapshot().review, null); await assert.rejects(access.decide(id, 'always'), /expired/);
  assert.equal(sqlite.raw(IDENTITY_PERMISSION_DATABASE).prepare('SELECT count(*) AS n FROM identity_list_access').get()!.n, 0);
});
for (const mode of ['before', 'after', 'omit'] as const) test(`failed ${mode} approval commit/readback never mirrors or returns permission`, async t => {
  const {access, policy, sqlite} = await setup(t); const pending = access.authorize(registration, signal(), empty); const denied = assert.rejects(pending, /unavailable/);
  sqlite.faults.push({prefix: mode === 'omit' ? 'INSERT INTO identity_list_access' : 'COMMIT', mode});
  await access.decide(access.getSnapshot().review!.id, 'always'); await denied;
  assert.deepEqual(policy.at(-1), []); assert.equal(access.getSnapshot().grants.length, 0); assert.equal(access.getSnapshot().error, 'Public list approval could not be saved.');
});
test('identity revocation during commit suppresses permission delivery and native mirroring', async t => {
  const {access, policy, sqlite, current} = await setup(t);
  const pending = access.authorize(registration, signal(), empty); const denied = assert.rejects(pending, /unavailable/);
  sqlite.onStep = sql => {if (sql === 'COMMIT') current.user = hex(8);};
  await access.decide(access.getSnapshot().review!.id, 'always'); await denied; assert.deepEqual(policy.at(-1), []);
});
test('failed revocation remains denied in process and discloses uncertain persistent state', async t => {
  const {access, policy, sqlite} = await setup(t);
  const pending = access.authorize(registration, signal(), empty); await access.decide(access.getSnapshot().review!.id, 'always'); const guard = await pending;
  sqlite.faults.push({prefix: 'DELETE FROM identity_list_access', mode: 'before'});
  await assert.rejects(access.revoke(access.getSnapshot().grants[0]!), /unavailable/); assert.throws(guard, /revoked/); assert.deepEqual(policy.at(-1), []);
  assert.match(access.getSnapshot().error!, /Restart may restore/);
});
test('corrupt stored owner cannot become a native allowance on reopen', async t => {
  const {access, native, sqlite, current, policy} = await setup(t); await access.close();
  sqlite.raw(IDENTITY_PERMISSION_DATABASE).prepare('INSERT INTO identity_list_access (user, publisher, app) VALUES (?, ?, ?)').run('invalid', hex(2), 'app');
  await assert.rejects(openIdentityListAccess(sqlite, 'android', native, () => current.user)); assert.deepEqual(policy.at(-1), []);
});
test('an uncertain approval commit requires a new explicit decision before a retry may mirror its durable row',async t=>{
 const {access,sqlite,policy}=await setup(t);const first=access.authorize(registration,signal(),empty);const rejected=assert.rejects(first,/unavailable/);
 sqlite.faults.push({prefix:'COMMIT',mode:'after'});await access.decide(access.getSnapshot().review!.id,'always');await rejected;assert.deepEqual(policy.at(-1),[]);
 const retry=access.authorize(registration,signal(),empty);assert.ok(access.getSnapshot().review);assert.deepEqual(policy.at(-1),[]);
 await access.decide(access.getSnapshot().review!.id,'always');(await retry)();assert.equal(policy.at(-1)!.length,1);assert.equal(access.getSnapshot().grants.length,1);
});

test('version 1 public permissions survive migration and cold reopen', async t => {
  const {access, sqlite, native, current, policy} = await setup(t);
  const approved = access.authorize(registration, signal(), empty);
  await access.decide(access.getSnapshot().review!.id, 'always');
  (await approved)();
  await access.close();
  const raw = sqlite.raw(IDENTITY_PERMISSION_DATABASE);
  raw.exec('DROP TABLE identity_sensitive_access; DROP TABLE identity_message_access; PRAGMA user_version = 1');
  const migrated = await openIdentityListAccess(sqlite, 'android', native, () => current.user);
  (await migrated.authorize(registration, signal(), empty))();
  assert.equal(migrated.getSnapshot().review, null);
  assert.deepEqual(policy.at(-1), [{...selected, publisher: registration.publisher, appId: registration.appId}]);
  await migrated.close();
  const cold = await openIdentityListAccess(sqlite, 'android', native, () => current.user);
  (await cold.authorize(registration, signal(), empty))();
  assert.equal(cold.getSnapshot().grants.length, 1);
  await cold.close();
});

for (const version of [2, 3, 4]) {
  test(`version ${version} migration keeps list, zap and block permissions and asks for messages again`, async t => {
    const {access, sqlite, native, current, policy} = await setup(t);
    await access.close();
    const raw = sqlite.raw(IDENTITY_PERMISSION_DATABASE);
    const scopes = [...(version < 4 ? ['private-bookmarks'] : []), 'zaps', 'blocks', ...(version > 2 ? ['relay-direct'] : [])];
    const scopeSql = scopes.map(scope => `'${scope}'`).join(', ');
    raw.exec('DROP TABLE identity_sensitive_access; DROP TABLE identity_message_access');
    raw.exec(`CREATE TABLE identity_sensitive_access (user TEXT NOT NULL, publisher TEXT NOT NULL, app TEXT NOT NULL, scope TEXT NOT NULL CHECK (scope IN (${scopeSql})), PRIMARY KEY (user, publisher, app, scope)) WITHOUT ROWID`);
    raw.exec(`PRAGMA user_version = ${version}`);
    const app = [registration.user, registration.publisher, registration.appId] as const;
    raw.prepare('INSERT INTO identity_list_access VALUES (?, ?, ?)').run(...app);
    for (const scope of scopes) raw.prepare('INSERT INTO identity_sensitive_access VALUES (?, ?, ?, ?)').run(...app, scope);
    const migrated = await openIdentityListAccess(sqlite, 'android', native, () => current.user);
    const expected = [undefined, 'blocks', 'zaps'];
    assert.deepEqual(migrated.getSnapshot().grants.map(grant => grant.scope), expected);
    assert.deepEqual(policy.at(-1)?.map(grant => grant.scope), expected);
    assert.equal(raw.prepare('PRAGMA user_version').get()!.user_version, 5);
    for (const scope of ['private-bookmarks', 'relay-direct'])
      assert.throws(() => raw.prepare('INSERT INTO identity_sensitive_access VALUES (?, ?, ?, ?)').run(...app, scope), /CHECK constraint failed/);
    (await migrated.authorize(registration, signal(), empty))();
    const direct = migrated.authorize(registration, signal(), empty, undefined, 'relay-direct');
    const denial = assert.rejects(direct, /denied/);
    assert.deepEqual(migrated.getSnapshot().review?.owner, messageOwner);
    await migrated.decide(migrated.getSnapshot().review!.id, 'decline');
    await denial;
    await migrated.close();
  });
}

const messageOwner = {user: registration.user, publisher: registration.publisher, appId: registration.appId, scope: 'relay-direct', version: registration.version};
type Access = Awaited<ReturnType<typeof openIdentityListAccess>>;
const messages = (access: Access, change: Partial<NativeRegistration> = {}) => access.authorize({...registration, ...change}, signal(), empty, undefined, 'relay-direct');
/** Answers the review a request raises, and returns the guard an allowed request receives. */
async function answer(access: Access, decision: 'once' | 'always', change: Partial<NativeRegistration> = {}) {
  const request = messages(access, change);
  await access.decide(access.getSnapshot().review!.id, decision);
  return request;
}
async function asksAgain(access: Access, change: Partial<NativeRegistration> = {}) {
  const refused = assert.rejects(messages(access, change), /denied/);
  assert.ok(access.getSnapshot().review);
  await access.decide(access.getSnapshot().review!.id, 'decline');
  await refused;
}
const card = (change: Partial<{id: string; version: string}> = {}) =>
  ({id: registration.sessionId, publisher: registration.publisher, appId: registration.appId, version: registration.version, ...change});
const settled = async (access: Access) => {
  do { await new Promise(resolve => setImmediate(resolve)); } while (access.getSnapshot().busy);
};

test('a remembered message permission covers one version, survives a restart and leaves other versions to ask', async t => {
  const {access, sqlite, native, current, policy} = await setup(t);
  (await answer(access, 'always'))();
  assert.deepEqual(policy.at(-1), [messageOwner]);
  (await messages(access, {sessionId: 'two'}))();
  await asksAgain(access, {version: hex(9)});
  await access.close();
  const cold = await openIdentityListAccess(sqlite, 'android', native, () => current.user);
  (await messages(cold))();
  assert.deepEqual(policy.at(-1), [messageOwner]);
  assert.equal(cold.readsMessages(registration), true);
  assert.equal(cold.readsMessages({...registration, version: hex(9)}), false);
  await asksAgain(cold, {version: hex(9)});
});

test('allowing messages this time covers one card and is never stored', async t => {
  const {access, sqlite, native, current, policy} = await setup(t);
  (await answer(access, 'once'))();
  assert.deepEqual(policy.at(-1), [{...messageOwner, card: 'one'}]);
  assert.deepEqual(access.getSnapshot().grants, []);
  assert.equal(access.readsMessages(registration), true);
  (await messages(access))();
  for (const change of [{sessionId: 'two'}, {version: hex(9)}, {epoch: 1}]) await asksAgain(access, change);
  assert.equal(sqlite.raw(IDENTITY_PERMISSION_DATABASE).prepare('SELECT count(*) AS n FROM identity_message_access').get()!.n, 0);
  await access.close();
  assert.deepEqual(policy.at(-1), []);
  const cold = await openIdentityListAccess(sqlite, 'android', native, () => current.user);
  await asksAgain(cold);
});

for (const [ending, open] of [
  ['closing the card', {epoch: 0, cards: [], pins: [card()]}],
  ['replacing the card with an update', {epoch: 0, cards: [card({id: 'two', version: hex(9)})], pins: []}],
  ['an account change', {epoch: 1, cards: [card()], pins: []}],
  ['having no active account', null],
] as const) test(ending + ' ends message access allowed this time', async t => {
  const {access, policy} = await setup(t);
  access.synchronize({epoch: 0, cards: [card()], pins: []});
  const guard = await answer(access, 'once');
  access.synchronize({epoch: 0, cards: [card(), card({id: 'two'})], pins: []});
  guard();
  access.synchronize(open);
  assert.throws(guard, /revoked/);
  assert.deepEqual(policy.at(-1), []);
  assert.equal(access.readsMessages(registration), false);
  await asksAgain(access);
});

test('a remembered version is forgotten once another version replaces it, and stays while it is only closed', async t => {
  const {access, sqlite, policy} = await setup(t);
  const guard = await answer(access, 'always');
  for (const open of [{epoch: 0, cards: [card()], pins: []}, {epoch: 0, cards: [], pins: []}, null]) {
    access.synchronize(open);
    await settled(access);
    guard();
  }
  access.synchronize({epoch: 0, cards: [card({id: 'two', version: hex(9)})], pins: []});
  assert.throws(guard, /revoked/);
  assert.deepEqual(policy.at(-1), []);
  await settled(access);
  assert.deepEqual([access.getSnapshot().grants, access.getSnapshot().denied], [[], []]);
  assert.equal(sqlite.raw(IDENTITY_PERMISSION_DATABASE).prepare('SELECT count(*) AS n FROM identity_message_access').get()!.n, 0);
  await asksAgain(access);
});

test('revoking a remembered version also ends message access allowed this time', async t => {
  const {access, policy} = await setup(t);
  const temporary = await answer(access, 'once');
  const remembered = await answer(access, 'always', {sessionId: 'two'});
  await access.revoke(access.getSnapshot().grants[0]!);
  assert.throws(temporary, /revoked/);
  assert.throws(remembered, /revoked/);
  assert.deepEqual(policy.at(-1), []);
});

test('only message access can be allowed for one time', async t => {
  const {access, policy} = await setup(t);
  const refused = assert.rejects(access.authorize(registration, signal(), empty), /denied/);
  await access.decide(access.getSnapshot().review!.id, 'once');
  await refused;
  assert.deepEqual(policy.at(-1), []);
});

test('temporary and remembered permissions share the native limit', async t => {
  const {access, policy} = await setup(t);
  for (let index = 0; index < 64; index++) (await answer(access, 'once', {sessionId: 'card-' + index}))();
  for (const decision of ['once', 'always'] as const) {
    await assert.rejects(answer(access, decision, {sessionId: 'more'}), /unavailable/);
    assert.equal(policy.at(-1)!.length, 64);
  }
  assert.deepEqual(access.getSnapshot().grants, []);
});

test('the open cards, pins and account reach the permission service while one is active', () => {
  const listeners = {identity: new Set<() => void>(), workspace: new Set<() => void>()};
  const subscribe = (set: Set<() => void>) => (listener: () => void) => { set.add(listener); return () => { set.delete(listener); }; };
  const napplet = {...card(), title: 'Notes', source: 'published' as const};
  let phase: 'ready' | 'confirming' | 'switching' = 'ready', sessions = [napplet], error: string | null = null;
  const identity = {subscribe: subscribe(listeners.identity), getSnapshot: () => ({phase, session: {epoch: 3,
    workspace: {subscribe: subscribe(listeners.workspace), getSnapshot: () => ({error, workspace: {sessions}})}}})};
  const seen: unknown[] = [];
  const stop = bindMessageAccessOwner(identity as unknown as Parameters<typeof bindMessageAccessOwner>[0], {synchronize: open => seen.push(open)});
  assert.deepEqual(seen.pop(), {epoch: 3, cards: [napplet], pins: []});
  const change = (kind: keyof typeof listeners) => { for (const listener of listeners[kind]) listener(); return seen.pop(); };
  sessions = [];
  assert.deepEqual(change('workspace'), {epoch: 3, cards: [], pins: []});
  phase = 'confirming';
  assert.ok(change('identity'));
  phase = 'switching';
  assert.equal(change('identity'), null);
  phase = 'ready'; error = 'REVOKED';
  assert.equal(change('workspace'), null);
  stop();
  assert.deepEqual([listeners.identity.size, listeners.workspace.size], [0, 0]);
});
