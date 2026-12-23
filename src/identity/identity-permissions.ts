import {createConnection} from '../storage/connection.ts';
import {eraseUserRows} from '../storage/erase.ts';
import {configure} from '../storage/schema.ts';
import {fail, type SQLiteModule, type SQLiteConnection} from '../storage/ports.ts';
import {decodeNativeRegistration, type NativeRegistration} from '../runtime/capability-protocol.ts';
import {IdentityDataError} from './identity-contract.ts';
import type {IdentityPermissionPort} from './identity-service.ts';
import {createTemporaryMessageAccess, readsMessages, type MessageReader, type OpenNapplets} from './message-access.ts';
import {key, owner, type IdentityListOwner, type IdentityPermissionScope} from './permission-owner.ts';
export type {IdentityListOwner, IdentityPermissionScope} from './permission-owner.ts';
export const IDENTITY_PERMISSION_DATABASE = 'hypergolic-identity-list-access-v1.db';
const TABLE = 'CREATE TABLE identity_list_access (user TEXT NOT NULL, publisher TEXT NOT NULL, app TEXT NOT NULL, PRIMARY KEY (user, publisher, app)) WITHOUT ROWID';
const SENSITIVE_TABLE_V2 = "CREATE TABLE identity_sensitive_access (user TEXT NOT NULL, publisher TEXT NOT NULL, app TEXT NOT NULL, scope TEXT NOT NULL CHECK (scope IN ('private-bookmarks', 'zaps', 'blocks')), PRIMARY KEY (user, publisher, app, scope)) WITHOUT ROWID";
const SENSITIVE_TABLE_V3 = SENSITIVE_TABLE_V2.replace("'blocks'", "'blocks', 'relay-direct'");
const SENSITIVE_TABLE_V4 = SENSITIVE_TABLE_V3.replace("'private-bookmarks', ", "");
const SENSITIVE_TABLE = SENSITIVE_TABLE_V2.replace("'private-bookmarks', ", "");
const MESSAGE_TABLE = 'CREATE TABLE identity_message_access (user TEXT NOT NULL, publisher TEXT NOT NULL, app TEXT NOT NULL, version TEXT NOT NULL, PRIMARY KEY (user, publisher, app, version)) WITHOUT ROWID';
/** Shared by remembered and temporary permissions, and by both native hosts. */
const MAX_PERMISSIONS = 64;
/** 'once' lasts until the card closes and applies only to message access. */
export type IdentityPermissionDecision = 'once' | 'always' | 'decline';
export interface IdentityListNativePolicy {replace(owners: readonly IdentityListOwner[]): void}
export type IdentityListReview = Readonly<{id: number; origin: Pick<NativeRegistration, 'sessionId' | 'generation' | 'epoch'>; owner: IdentityListOwner; source: 'published' | 'bundled'}>;
export type IdentityListAccessSnapshot = Readonly<{grants: readonly IdentityListOwner[]; denied: readonly IdentityListOwner[]; review: IdentityListReview | null; busy: boolean; error: string | null}>;
export interface IdentityListAccess extends IdentityPermissionPort {
  getSnapshot(): IdentityListAccessSnapshot; subscribe(listener: () => void): () => void;
  decide(id: number, decision: IdentityPermissionDecision): Promise<void>;
  /** Whether this exact version can read messages now, through a remembered or a temporary permission. */
  readsMessages(napplet: MessageReader): boolean;
  /** Follow the workspace: null while no account is active. Ends temporary access and forgets replaced versions. */
  synchronize(open: OpenNapplets | null): void;
  revoke(owner: IdentityListOwner): Promise<void>;
  dismissPending(): void;
  /** Forgets every permission of an identity that no longer exists. */
  eraseUser(user: string): Promise<void>;
  close(): Promise<void>;
}
async function readPermissions(connection: ReturnType<typeof createConnection>, check: () => void): Promise<readonly IdentityListOwner[]> {
    const rows = await connection.access(check).all<{user: string; publisher: string; app: string; scope: IdentityPermissionScope | null; version: string | null}>(
      "SELECT user, publisher, app, NULL AS scope, NULL AS version FROM identity_list_access UNION ALL SELECT user, publisher, app, scope, NULL FROM identity_sensitive_access UNION ALL SELECT user, publisher, app, 'relay-direct', version FROM identity_message_access ORDER BY user, publisher, app, scope, version LIMIT 65");
    if (rows.length > MAX_PERMISSIONS) return fail('CORRUPT_STORAGE');
    const owners = rows.map(row => owner({user: row.user, publisher: row.publisher, appId: row.app,
      ...(row.scope === null ? {} : {scope: row.scope}), ...(row.version === null ? {} : {version: row.version})}));
    if (new Set(owners.map(key)).size !== owners.length) return fail('CORRUPT_STORAGE');
    return Object.freeze(owners);
}
async function initializePermissions(connection: ReturnType<typeof createConnection>, db: SQLiteConnection, platform: 'android' | 'ios'): Promise<void> {
    await configure(db, platform);
    await connection.transaction(() => connection.assertOpen(), async io => {
      const [versions, objects] = await Promise.all([
        io.all<{user_version: number}>('PRAGMA user_version'),
        io.all<{type: string; name: string; sql: string}>("SELECT type, name, sql FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' ORDER BY name"),
      ]);
      if (versions.length !== 1) return fail('CORRUPT_STORAGE');
      const stored = versions[0]!.user_version;
      const known: readonly (readonly string[] | undefined)[] = [[], [TABLE], [TABLE, SENSITIVE_TABLE_V2], [TABLE, SENSITIVE_TABLE_V3],
        [TABLE, SENSITIVE_TABLE_V4], [TABLE, MESSAGE_TABLE, SENSITIVE_TABLE]];
      const expected = known[stored];
      if (!expected || expected.length !== objects.length ||
          objects.some((object, index) => object.type !== 'table' || object.sql !== expected[index])) return fail('CORRUPT_STORAGE');
      if (stored === 0) await db.execAsync(TABLE);
      if (stored < 2) {
        await db.execAsync(SENSITIVE_TABLE);
      } else if (stored < 5) {
        // Message permissions stored before version 5 name no napplet version, so each one is asked for again.
        await db.execAsync('ALTER TABLE identity_sensitive_access RENAME TO identity_sensitive_access_previous');
        await db.execAsync(SENSITIVE_TABLE);
        await db.execAsync("INSERT INTO identity_sensitive_access (user, publisher, app, scope) SELECT user, publisher, app, scope FROM identity_sensitive_access_previous WHERE scope IN ('zaps', 'blocks')");
        await db.execAsync('DROP TABLE identity_sensitive_access_previous');
      }
      if (stored < 5) {
        await db.execAsync(MESSAGE_TABLE);
        await db.execAsync('PRAGMA user_version = 5');
      }
    });
}
async function openPermissions(sqlite: SQLiteModule, platform: 'android' | 'ios') {
  const db = await sqlite.openDatabaseAsync(IDENTITY_PERMISSION_DATABASE, {useNewConnection: true, enableChangeListener: false});
  const connection = createConnection(db);
  try {
    await initializePermissions(connection, db, platform);
    return {connection, stored: await readPermissions(connection, () => connection.assertOpen())};
  } catch (failure) {await connection.abort(); throw failure;}
}
/** Snapshot before callbacks, which can synchronously remove or register listeners. */
function eachSnapshot<T>(values: Iterable<T>, callback: (value: T) => void): void {
  const snapshot = Array.from(values);
  for (const value of snapshot) callback(value);
}
type PermissionConnection = ReturnType<typeof createConnection>;
type PermissionLease = ReturnType<PermissionConnection['lease']>;
async function rememberPermission(connection: PermissionConnection, lease: PermissionLease, value: IdentityListOwner, signal: AbortSignal): Promise<readonly IdentityListOwner[]> {
  return lease.submit({signal}, check => connection.transaction(check, async io => {
    const existing = await readPermissions(connection, check);
    if (existing.length >= MAX_PERMISSIONS && !existing.some(row => key(row) === key(value))) throw new IdentityDataError('public list permission limit');
    const present = existing.some(row => key(row) === key(value));
    if (!present) {
      const inserted = value.version
        ? await io.run('INSERT INTO identity_message_access (user, publisher, app, version) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING', value.user, value.publisher, value.appId, value.version)
        : value.scope
        ? await io.run('INSERT INTO identity_sensitive_access (user, publisher, app, scope) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING', value.user, value.publisher, value.appId, value.scope)
        : await io.run('INSERT INTO identity_list_access (user, publisher, app) VALUES (?, ?, ?) ON CONFLICT DO NOTHING', value.user, value.publisher, value.appId);
      if (inserted !== 1) return fail('STORAGE_FAILURE');
    }
    const saved = await readPermissions(connection, check);
    if (!saved.some(row => key(row) === key(value)) || saved.length !== existing.length + (present ? 0 : 1)) return fail('STORAGE_FAILURE');
    return saved;
  }));
}
async function forgetPermission(connection: PermissionConnection, lease: PermissionLease, value: IdentityListOwner): Promise<readonly IdentityListOwner[]> {
  return lease.submit(undefined, check => connection.transaction(check, async io => {
    const deleted = value.version
      ? await io.run('DELETE FROM identity_message_access WHERE user = ? AND publisher = ? AND app = ? AND version = ?', value.user, value.publisher, value.appId, value.version)
      : value.scope
      ? await io.run('DELETE FROM identity_sensitive_access WHERE user = ? AND publisher = ? AND app = ? AND scope = ?', value.user, value.publisher, value.appId, value.scope)
      : await io.run('DELETE FROM identity_list_access WHERE user = ? AND publisher = ? AND app = ?', value.user, value.publisher, value.appId);
    if (deleted !== 1) return fail('STORAGE_FAILURE');
    const saved = await readPermissions(connection, check);
    if (saved.some(row => key(row) === key(value))) return fail('STORAGE_FAILURE');
    return saved;
  }));
}
function permissionGuard(readers: Set<() => void>, value: IdentityListOwner, signal: AbortSignal, onRevoke: () => void, activeOwner: (value: IdentityListOwner) => void, revision: () => number, holds: () => boolean): () => void {
  const stop = () => {readers.delete(onRevoke); signal.removeEventListener('abort', stop);};
  readers.add(onRevoke); signal.addEventListener('abort', stop, {once: true});
  if (signal.aborted) stop();
  const expected = revision();
  return () => {activeOwner(value); if (revision() !== expected || !holds()) throw new IdentityDataError('public list access revoked');};
}
type PendingRequest = {active: () => void; signal: AbortSignal; onRevoke: () => void};
type Pending = PendingRequest & {review: IdentityListReview; stop: () => void; resolve(check: () => void): void; reject(error: Error): void};
/** At most two requests wait for an answer, and only one per permission. */
function createReviewQueue(changed: () => void) {
  const pending = new Map<number, Pending>();
  let counter = 0;
  const finish = (item: Pending, check: (() => void) | null, reason = 'public list access denied') => {
    if (!pending.delete(item.review.id)) return;
    item.signal.removeEventListener('abort', item.stop);
    if (check) item.resolve(check); else item.reject(new IdentityDataError(reason));
    changed();
  };
  return Object.freeze({
    finish,
    first: () => pending.values().next().value,
    get: (id: number) => pending.get(id),
    full: (value: IdentityListOwner) => pending.size >= 2 || [...pending.values()].some(item => key(item.review.owner) === key(value)),
    add(origin: NativeRegistration, value: IdentityListOwner, request: PendingRequest): Promise<() => void> {
      if (!Number.isSafeInteger(++counter)) throw new IdentityDataError('public list approval limit');
      const review = Object.freeze({id: counter, origin, owner: value, source: origin.fixture === 'published' ? 'published' as const : 'bundled' as const});
      return new Promise((resolve, reject) => {
        const item: Pending = {...request, review, resolve, reject, stop: () => finish(item, null, 'public list request cancelled')};
        pending.set(review.id, item); request.signal.addEventListener('abort', item.stop, {once: true}); changed();
        if (request.signal.aborted) item.stop();
      });
    },
    dismiss(reason: string) {eachSnapshot(pending.values(), item => finish(item, null, reason));},
  });
}
type Origin = Pick<NativeRegistration, 'sessionId' | 'epoch'>;
/** What is allowed now, remembered and temporary, with the copy the native host enforces. */
function createGrantLedger(native: IdentityListNativePolicy, stored: readonly IdentityListOwner[]) {
  let grants = stored;
  const denied = new Set<string>(), temporary = createTemporaryMessageAccess();
  const stores = (value: IdentityListOwner) => grants.some(row => key(row) === key(value));
  const permitted = () => grants.filter(value => !denied.has(key(value)));
  const allowed = () => [...permitted(), ...temporary.owners()];
  const mirror = () => native.replace(allowed());
  const settle = (next: readonly IdentityListOwner[], value: IdentityListOwner) => {grants = next; denied.delete(key(value));};
  return Object.freeze({
    stores, mirror, settle, temporary,
    load: (next: readonly IdentityListOwner[]) => {grants = next;},
    view: () => ({grants, denied: Object.freeze(grants.filter(value => denied.has(key(value))))}),
    deny: (value: IdentityListOwner) => {denied.add(key(value));},
    holds: (value: IdentityListOwner, origin: Origin) => permitted().some(row => key(row) === key(value)) || temporary.holds(value, origin),
    readsMessages: (napplet: MessageReader) => readsMessages(allowed(), napplet),
    replaced: (user: string) => temporary.replaced(permitted(), user),
    assertRoom(value: IdentityListOwner) {
      if (grants.length + temporary.owners().length >= MAX_PERMISSIONS && !stores(value)) throw new IdentityDataError('public list permission limit');
    },
  });
}
async function forgetIdentity(unavailable: boolean, user: string, connection: PermissionConnection, ledger: ReturnType<typeof createGrantLedger>,
  change: (work: (lease: PermissionLease) => Promise<void>) => Promise<void>): Promise<void> {
  if (unavailable) throw new IdentityDataError('public list revocation unavailable');
  await change(async lease => {
    await eraseUserRows(connection, user, ['identity_list_access', 'identity_sensitive_access', 'identity_message_access']);
    ledger.load(await lease.submit(undefined, check => readPermissions(connection, check)));
    ledger.mirror();
  });
}
/** No guest receives this service, SQL connection, native mirror, decision or revocation method. */
export async function openIdentityListAccess(sqlite: SQLiteModule, platform: 'android' | 'ios', native: IdentityListNativePolicy, currentUser: () => string): Promise<IdentityListAccess> {
  native.replace([]);
  const {connection, stored} = await openPermissions(sqlite, platform);
  const ledger = createGrantLedger(native, stored);
  let revision = 0, closed = false, busy = false, error: string | null = null;
  const listeners = new Set<() => void>(), readers = new Set<() => void>();
  const reviews = createReviewQueue(() => publish());
  let snapshot: IdentityListAccessSnapshot = Object.freeze({...ledger.view(), review: null, busy, error});
  const publish = () => {snapshot = Object.freeze({...ledger.view(), review: reviews.first()?.review ?? null, busy, error}); for (const listener of listeners) {try {listener();} catch { /* Presentation cannot change authority. */ }}};
  const activeOwner = (value: IdentityListOwner) => {connection.assertOpen(); if (closed || currentUser() !== value.user) throw new IdentityDataError('public list owner changed');};
  const permission = (value: IdentityListOwner, origin: Origin, signal: AbortSignal, onRevoke: () => void) =>
    permissionGuard(readers, value, signal, onRevoke, activeOwner, () => revision, () => ledger.holds(value, origin));
  /** One stored change at a time. Requests that arrive meanwhile are refused as busy. */
  const change = async (active: () => void, work: (lease: PermissionLease) => Promise<void>) => {
    busy = true; publish(); const lease = connection.lease(active);
    try {await work(lease);} finally {lease.revoke(); busy = false; publish();}
  };
  const forgetReplaced = async (): Promise<void> => {
    const value = closed || busy ? undefined : ledger.replaced(currentUser());
    if (!value) return;
    ledger.deny(value);
    await change(() => connection.assertOpen(), async lease => {
      ledger.mirror();
      ledger.settle(await forgetPermission(connection, lease, value), value);
    }).catch(() => { /* The old version stays denied, and Settings offers Revoke again. */ });
    await forgetReplaced();
  };
  try {ledger.mirror(); publish();}
  catch (failure) {try {native.replace([]);} catch { /* Initialization remains denied. */ } await connection.abort(); throw failure;}
  return Object.freeze({
    getSnapshot: () => snapshot,
    subscribe(listener: () => void) {listeners.add(listener); return () => {listeners.delete(listener);};},
    async authorize(registration: NativeRegistration, signal: AbortSignal, assertActive: () => void, onRevoke: () => void = () => {}, scope?: IdentityPermissionScope) {
      const captured = decodeNativeRegistration(registration), value = owner({user: captured.user, publisher: captured.publisher, appId: captured.appId,
        ...(scope === undefined ? {} : {scope}), ...(scope === 'relay-direct' ? {version: captured.version} : {})});
      const active = () => {activeOwner(value); if (signal.aborted) throw new IdentityDataError('public list request cancelled'); assertActive();};
      active();
      if (ledger.holds(value, captured)) {const check = permission(value, captured, signal, onRevoke); check(); return check;}
      if (busy || reviews.full(value)) throw new IdentityDataError('public list approval busy');
      error = null;
      return reviews.add(captured, value, {active, signal, onRevoke});
    },
    async decide(id: number, decision: IdentityPermissionDecision) {
      const item = reviews.get(id);
      if (!item || busy || snapshot.review?.id !== id) throw new IdentityDataError('public list review expired');
      const {owner: value, origin} = item.review;
      if (decision === 'decline' || decision === 'once' && value.version === undefined) {reviews.finish(item, null); return;}
      error = null;
      await change(item.active, async lease => {
        ledger.assertRoom(value);
        item.active();
        const next = decision === 'once' ? null : await rememberPermission(connection, lease, value, item.signal);
        item.active();
        if (next) ledger.settle(next, value); else ledger.temporary.allow(value, origin);
        ledger.mirror();
        const check = permission(value, origin, item.signal, item.onRevoke); check(); reviews.finish(item, check);
      }).catch(() => {
        error = value.scope ? 'Identity access could not be saved.' : 'Public list approval could not be saved.';
        reviews.finish(item, null, 'public list approval unavailable'); publish();
      });
      await forgetReplaced();
    },
    readsMessages: (napplet: MessageReader) => !closed && ledger.readsMessages(napplet),
    synchronize(next: OpenNapplets | null) {
      if (closed) return;
      if (ledger.temporary.follow(next)) try {ledger.mirror();} catch { /* The native host clears every permission when a replacement fails. */ }
      void forgetReplaced();
    },
    async revoke(input: IdentityListOwner) {
      const value = owner(input); activeOwner(value);
      if (busy || !ledger.stores(value)) throw new IdentityDataError('public list revocation unavailable');
      revision++; ledger.deny(value); ledger.temporary.revoke(value); error = null;
      await change(() => activeOwner(value), async lease => {
        ledger.mirror();
        eachSnapshot(readers, stop => stop());
        reviews.dismiss('public list permission changed');
        ledger.settle(await forgetPermission(connection, lease, value), value);
        ledger.mirror();
      }).catch(() => {
        error = 'Revocation could not be saved. Restart may restore the prior permission.'; publish();
        throw new IdentityDataError('public list revocation unavailable');
      });
    },
    eraseUser: (user: string) => forgetIdentity(closed || busy || currentUser() === user, user, connection, ledger, work => change(() => connection.assertOpen(), work)),
    dismissPending() {reviews.dismiss('public list review dismissed');},
    async close() {closed = true; revision++; ledger.temporary.clear(); native.replace([]); eachSnapshot(readers, stop => stop()); readers.clear(); reviews.dismiss('public list access closed'); listeners.clear(); await connection.close();},
  });
}
