import { createConnection, type Access } from '../storage/connection.ts';
import { publicKey, utf8Bytes } from '../storage/codec.ts';
import { eraseUserRows } from '../storage/erase.ts';
import { configure } from '../storage/schema.ts';
import { fail, type RequestOptions, type SQLiteModule, type TrustedUser } from '../storage/ports.ts';
import { assertVerifiedArtifact, MAX_MANIFEST_BYTES, verifyManifest, type VerifiedNappletArtifact, type VerifiedNappletManifest } from '../napplets/verified-artifact.ts';
import { routingRole, routingText, stableConvention, type IntentContract } from './routing-contract.ts';
import {referenceForPublishedPin} from '../napplets/resolve-link.ts';
import {rootPublisher,snapshotEventId} from '../napplets/published-identity.ts';
import {verifiedPublicationIdentity} from '../napplets/verified-publication-identity.ts';

const NAMED_ROUTING_DATABASE = 'hypergolic-routing-v1.db';
export const ROUTING_DATABASE = 'hypergolic-routing-v2.db';
export const CATALOG_LIMITS = Object.freeze({ perIdentity: 64, total: 256, bytes: 4 * 1024 * 1024 });
const CATALOG = 'CREATE TABLE routing_catalog (user TEXT NOT NULL, publisher TEXT NOT NULL, app_id TEXT NOT NULL, event_id TEXT NOT NULL, signed_event TEXT NOT NULL CHECK (length(CAST(signed_event AS BLOB)) <= 65536), PRIMARY KEY (user, publisher, app_id)) WITHOUT ROWID';
const DEFAULTS = 'CREATE TABLE routing_defaults (user TEXT NOT NULL, archetype TEXT NOT NULL, publisher TEXT NOT NULL, app_id TEXT NOT NULL, PRIMARY KEY (user, archetype), FOREIGN KEY (user, publisher, app_id) REFERENCES routing_catalog (user, publisher, app_id) ON DELETE CASCADE) WITHOUT ROWID';
export type HandlerRole = Readonly<{ archetype: string; conventions: readonly string[]; contracts?: readonly IntentContract[] }>;
export type CatalogHandler = Readonly<{ publisher: string; appId: string; eventId: string; version: string; title: string; roles: readonly HandlerRole[]; manifest: VerifiedNappletManifest }>;
export type HandlerPreference = Readonly<{ archetype: string; publisher: string; appId: string }>;
export type CatalogSnapshot = Readonly<{ handlers: readonly CatalogHandler[]; defaults: readonly HandlerPreference[] }>;
type HandlerKey = Readonly<{ publisher: string; appId: string }>;
export type ReviewedDefaultImport = Readonly<{
  archetype: string;
  current: HandlerKey | null;
  target: Readonly<HandlerKey & { eventId: string; version: string }> | null;
}>;
export interface RoutingCatalog {
  remember(owner: TrustedUser, artifact: VerifiedNappletArtifact, options?: RequestOptions): Promise<readonly string[]>;
  list(owner: TrustedUser, options?: RequestOptions): Promise<CatalogSnapshot>;
  inspect(owner: TrustedUser, options?: RequestOptions): Promise<CatalogSnapshot>;
  prefer(owner: TrustedUser, archetype: string, handler: Readonly<{ publisher: string; appId: string; eventId?: string }> | null, options?: RequestOptions): Promise<void>;
  importDefault(owner: TrustedUser, reviewed: ReviewedDefaultImport, options?: RequestOptions): Promise<void>;
  remove(owner: TrustedUser, handler: Readonly<{ publisher: string; appId: string }>, options?: RequestOptions): Promise<void>;
  eraseUser(user: string): Promise<void>;
  close(): Promise<void>;
}
function legacyRoles(manifest: VerifiedNappletManifest): readonly HandlerRole[] {
  const roles = new Map<string, Set<string>>();
  for (const tag of manifest.tags) {
    if (tag[0] !== 'archetype') continue;
    if (tag.length < 2 || tag.length > 18) return fail('INVALID_INPUT');
    const archetype = routingRole(tag[1]);
    const conventions = roles.get(archetype) ?? new Set<string>();
    for (const convention of tag.slice(2)) conventions.add(stableConvention(convention));
    roles.set(archetype, conventions);
    if (roles.size > 16 || conventions.size > 16) return fail('QUOTA_EXCEEDED');
  }
  return Object.freeze([...roles].map(([archetype, conventions]) => Object.freeze({ archetype, conventions: Object.freeze([...conventions]) })));
}

export function modernRoles(manifest: VerifiedNappletManifest): readonly HandlerRole[] {
  if (!manifest.requiredDomains.includes('intent') && !manifest.optionalDomains.includes('intent')) return [];
  const roles = new Map<string, Map<string, IntentContract | null>>();
  for (const tag of manifest.tags) {
    if (tag[0] !== 'z' || tag.length !== 2) continue;
    try {
      const role = routingRole(tag[1]);
      if (roles.size < 16 && !roles.has(role)) roles.set(role, new Map());
    } catch { /* Unusable advertisements do not invalidate the manifest. */ }
  }
  for (const tag of manifest.tags) {
    if (tag[0] !== 'i' || tag.length < 2 || tag.length > 18) continue;
    try {
      const convention = stableConvention(tag[1]);
      const separator = convention.indexOf('/');
      const contracts = roles.get(convention.slice('napplet:'.length, separator));
      if (!contracts) continue;
      routingRole(convention.slice(separator + 1));
      const params = Object.freeze(tag.slice(2).map(param => routingText(param, 128)));
      const existing = contracts.get(convention);
      if (existing === undefined && contracts.size < 16) contracts.set(convention, Object.freeze({convention, params}));
      else if (existing && JSON.stringify(existing.params) !== JSON.stringify(params)) contracts.set(convention, null);
    } catch { /* Unusable advertisements do not invalidate the manifest. */ }
  }
  const result: HandlerRole[] = [];
  for (const [archetype, byConvention] of roles) {
    const contracts = Object.freeze([...byConvention.values()].filter(contract => contract !== null));
    if (contracts.length) result.push(Object.freeze({archetype, contracts, conventions: Object.freeze(contracts.map(contract => contract.convention))}));
  }
  return Object.freeze(result);
}

/** Role metadata is taken only from a verified manifest, never from a guest request. */
function handlerFrom(manifest: VerifiedNappletManifest): CatalogHandler {
  const publication = verifiedPublicationIdentity(manifest);
  const appId = routingText(publication.appId, 255);
  const roles = manifest.format === 'nip-5d' ? modernRoles(manifest) : legacyRoles(manifest);
  const title = publication.kind === 35129 ? catalogNamedTitle(appId) : publication.title;
  return Object.freeze({ publisher: manifest.pubkey, appId, eventId: manifest.eventId, version: manifest.versionId, title,
    roles, manifest });
}
function catalogNamedTitle(appId: string): string {
  let title = '';
  for (const character of appId) {
    if (utf8Bytes(title + character) > 128) break;
    title += character;
  }
  return title;
}
const signedEvent = (manifest: VerifiedNappletManifest) => JSON.stringify({ id: manifest.id, pubkey: manifest.pubkey, created_at: manifest.created_at, kind: manifest.kind, tags: manifest.tags, content: manifest.content, sig: manifest.sig });
type Row = { publisher: string; app_id: string; event_id: string; signed_event: string };
type DefaultRow = {archetype:string;publisher:string;app_id:string};
const count = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
function identity(owner: TrustedUser): Readonly<{ user: string; active(): void }> {
  const user = publicKey(owner.user), assertActive = owner.assertActive;
  if (typeof assertActive !== 'function') return fail('INVALID_INPUT');
  return Object.freeze({ user, active: () => { if (owner.user !== user || owner.assertActive !== assertActive) fail('REVOKED'); assertActive(); } });
}
function key(value: Readonly<{ publisher: string; appId: string }>) {
  return { publisher: publicKey(value.publisher), appId: routingText(value.appId, 255) };
}
async function readDefault(io: Access, user: string, archetype: string): Promise<HandlerKey | null> {
  // The left join returns a row even for an unset default. An omitted read cannot pass as absence.
  const rows = await io.all<{ publisher: string | null; app_id: string | null }>(
    'SELECT publisher, app_id FROM (SELECT 1) LEFT JOIN routing_defaults ON user = ? AND archetype = ?', user, archetype);
  const row = rows[0];
  if (rows.length !== 1 || !row) return fail('STORAGE_FAILURE');
  if (row.publisher === null && row.app_id === null) return null;
  if (typeof row.publisher !== 'string' || typeof row.app_id !== 'string') return fail('CORRUPT_STORAGE');
  return {publisher: row.publisher, appId: row.app_id};
}

async function writeDefault(io: Access, user: string, archetype: string, selected: HandlerKey): Promise<void> {
  if (await io.run('INSERT INTO routing_defaults (user, archetype, publisher, app_id) VALUES (?, ?, ?, ?) ON CONFLICT(user, archetype) DO UPDATE SET publisher = excluded.publisher, app_id = excluded.app_id', user, archetype, selected.publisher, selected.appId) !== 1) return fail('STORAGE_FAILURE');
  const saved = await readDefault(io, user, archetype);
  if (saved?.publisher !== selected.publisher || saved.appId !== selected.appId) return fail('STORAGE_FAILURE');
}
/** Await every outstanding statement before a transaction can commit or roll back. */
async function completed<T>(requests: readonly Promise<T>[]): Promise<T[]> {
  const settled = await Promise.allSettled(requests);
  return settled.map(result => {if (result.status === 'rejected') throw result.reason; return result.value;});
}
async function verifiedRow(row: Row, check: () => void): Promise<CatalogHandler | null> {
  check();
  try {
    if (typeof row.signed_event !== 'string' || utf8Bytes(row.signed_event) > MAX_MANIFEST_BYTES) return fail('CORRUPT_STORAGE');
    const pubkey = publicKey(row.publisher), appId = routingText(row.app_id,255), eventId = row.event_id;
    if (typeof eventId !== 'string') return fail('CORRUPT_STORAGE');
    const manifest = await verifyManifest(referenceForPublishedPin(pubkey,appId,eventId), JSON.parse(row.signed_event));
    check(); if (manifest.eventId !== eventId) return fail('CORRUPT_STORAGE');
    return handlerFrom(manifest);
  } catch {check(); return null;}
}
// Always read the live SQLite row. Reuse a verification only for identical
// signed bytes and their exact owner, catalog key and event ID.
function createRowVerifier() {
  const entries = new Map<string, {payload: string; handler: CatalogHandler}>();
  let currentUser: string | undefined;
  return async (user: string, row: Row, check: () => void) => {
    check();
    if (currentUser !== user) { entries.clear(); currentUser = user; }
    const key = JSON.stringify([row.publisher, row.app_id]);
    const cached = entries.get(key);
    if (cached && cached.handler.eventId === row.event_id && cached.payload === row.signed_event) return cached.handler;
    entries.delete(key);
    const handler = await verifiedRow(row, check);
    if (handler) {
      if (entries.size >= CATALOG_LIMITS.perIdentity) entries.clear();
      entries.set(key, {payload: row.signed_event, handler});
    }
    return handler;
  };
}
async function applyReviewedDefault(io: Access, user: string, check: () => void,
  {archetype, current, target}: ReviewedDefaultImport): Promise<void> {
  const saved = await readDefault(io, user, archetype);
  if (saved?.publisher !== current?.publisher || saved?.appId !== current?.appId) return fail('REVOKED');
  if (target === null) {
    if (saved === null) return;
    if (await io.run('DELETE FROM routing_defaults WHERE user = ? AND archetype = ?', user, archetype) !== 1 ||
        await readDefault(io, user, archetype) !== null) return fail('STORAGE_FAILURE');
    return;
  }
  const rows = await io.all<Row>('SELECT publisher, app_id, event_id, signed_event FROM routing_catalog WHERE user = ? AND publisher = ? AND app_id = ?', user, target.publisher, target.appId);
  if (rows.length !== 1 || rows[0]!.event_id !== target.eventId) return fail('INVALID_INPUT');
  const handler = await verifiedRow(rows[0]!, check);
  if (handler?.publisher !== target.publisher || handler.appId !== target.appId || handler.version !== target.version ||
      handler.manifest.format !== 'nip-5d' || !handler.roles.some(role => role.archetype === archetype)) return fail('INVALID_INPUT');
  await writeDefault(io, user, archetype, target);
}
async function read(io: Access, user: string, check: () => void, verify: ReturnType<typeof createRowVerifier>, repair = true): Promise<CatalogSnapshot> {
  const rows = await io.all<Row>('SELECT publisher, app_id, event_id, signed_event FROM routing_catalog WHERE user = ? ORDER BY publisher, app_id', user);
  if (rows.length > CATALOG_LIMITS.perIdentity) return fail('CORRUPT_STORAGE');
  const verified = await completed(rows.map(row => verify(user, row, check))); check();
  const handlers = verified.filter((handler): handler is CatalogHandler => handler !== null);
  const rowsDefaults = await io.all<DefaultRow>('SELECT archetype, publisher, app_id FROM routing_defaults WHERE user = ? ORDER BY archetype', user);
  if (rowsDefaults.length > CATALOG_LIMITS.perIdentity * 16) return fail('CORRUPT_STORAGE');
  const defaults: HandlerPreference[] = [], invalid: string[] = [];
  for (const row of rowsDefaults) {
    const handler = handlers.find(item => item.publisher === row.publisher && item.appId === row.app_id);
    // An unavailable verifier or unknown manifest format must not erase a preference.
    if (!handler) continue;
    if (!handler.roles.some(role => role.archetype === row.archetype)) invalid.push(row.archetype);
    else defaults.push(Object.freeze({archetype: row.archetype, publisher: row.publisher, appId: row.app_id}));
  }
  if (repair) await completed(invalid.map(archetype => io.run('DELETE FROM routing_defaults WHERE user = ? AND archetype = ?', user, archetype)));
  return Object.freeze({handlers: Object.freeze(handlers), defaults: Object.freeze(defaults)});
}

const SCHEMA_SQL = "SELECT type, name, sql FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' ORDER BY name";
const DB_OPTIONS = {useNewConnection:true,enableChangeListener:false} as const;
function exactSchema(objects: readonly Record<string,unknown>[]): boolean {
  return objects.length === 2 && objects[0]!.name === 'routing_catalog' && objects[0]!.type === 'table' && objects[0]!.sql === CATALOG &&
    objects[1]!.name === 'routing_defaults' && objects[1]!.type === 'table' && objects[1]!.sql === DEFAULTS;
}

type LegacyRows = {rows: (Row & {user: string})[]; defaults: (DefaultRow & {user: string})[]};
/** Open the old catalog read-only and read one bounded, consistent snapshot. */
async function readNamedCatalog(sqlite: SQLiteModule): Promise<LegacyRows | null> {
  const legacy = await sqlite.openDatabaseAsync(NAMED_ROUTING_DATABASE,DB_OPTIONS);
  try {
    await legacy.execAsync('PRAGMA query_only = ON');
    await legacy.execAsync('PRAGMA busy_timeout = 1000');
    await legacy.execAsync('BEGIN');
    const versions = await legacy.getAllAsync<{user_version:number}>('PRAGMA user_version');
    const objects = await legacy.getAllAsync<Record<string,unknown>>(SCHEMA_SQL);
    if (versions.length !== 1) return fail('STORAGE_FAILURE');
    if (versions[0]!.user_version !== 1 || !exactSchema(objects)) return null;
    const bounds = await legacy.getAllAsync<{rows:number;bytes:number;defaults:number}>(
      'SELECT count(*) AS rows, COALESCE(sum(length(CAST(signed_event AS BLOB))),0) AS bytes, (SELECT count(*) FROM routing_defaults) AS defaults FROM routing_catalog');
    const b = bounds[0];
    if (bounds.length !== 1 || !b || !count(b.rows) || !count(b.bytes) || !count(b.defaults)) return fail('STORAGE_FAILURE');
    if (b.rows > CATALOG_LIMITS.total || b.bytes > CATALOG_LIMITS.bytes || b.defaults > CATALOG_LIMITS.total * 16) return null;
    const invalid = await legacy.getAllAsync<{invalid: number}>(`SELECT
      EXISTS(SELECT 1 FROM routing_catalog WHERE length(CAST(user AS BLOB)) != 64 OR length(CAST(publisher AS BLOB)) != 64
        OR length(CAST(event_id AS BLOB)) != 64 OR length(CAST(app_id AS BLOB)) NOT BETWEEN 1 AND 255)
      OR EXISTS(SELECT 1 FROM routing_defaults WHERE length(CAST(user AS BLOB)) != 64 OR length(CAST(publisher AS BLOB)) != 64
        OR length(CAST(archetype AS BLOB)) NOT BETWEEN 1 AND 64 OR length(CAST(app_id AS BLOB)) NOT BETWEEN 1 AND 255) AS invalid`);
    if (invalid.length !== 1) return fail('STORAGE_FAILURE');
    if (invalid[0]!.invalid) return null;
    const rows = await legacy.getAllAsync<Row & {user:string}>(
      'SELECT user,publisher,app_id,event_id,signed_event FROM routing_catalog');
    const defaults = await legacy.getAllAsync<DefaultRow & {user:string}>(
      'SELECT user,archetype,publisher,app_id FROM routing_defaults');
    if (rows.length !== b.rows || defaults.length !== b.defaults) return fail('STORAGE_FAILURE');
    if (rows.some(row => snapshotEventId(row.app_id) || rootPublisher(row.app_id))) return null;
    const keys = new Set(rows.map(row => JSON.stringify([row.user, row.publisher, row.app_id])));
    if (defaults.some(row => !keys.has(JSON.stringify([row.user, row.publisher, row.app_id])))) return null;
    const counts = new Map<string, number>();
    for (const row of rows) {
      const owned = (counts.get(row.user) ?? 0) + 1;
      if (owned > CATALOG_LIMITS.perIdentity) return null;
      counts.set(row.user, owned);
    }
    return {rows, defaults};
  } finally {
    try { if (await legacy.isInTransactionAsync()) await legacy.execAsync('ROLLBACK'); }
    finally { await legacy.closeAsync(); }
  }
}

async function copyNamedCatalog(sqlite: SQLiteModule, into: Access): Promise<void> {
  // Keep the read-only v1 file available for recovery. Failures writing v2 always roll back.
  let legacy: LegacyRows | null;
  try { legacy = await readNamedCatalog(sqlite); }
  catch (error) {
    if (error instanceof Error && /SQLITE_(?:CORRUPT|NOTADB)\b|database disk image is malformed|file is not a database/i.test(error.message)) return;
    throw error;
  }
  if (!legacy) return;
  const {rows, defaults} = legacy;
  for (const row of rows) if (await into.run('INSERT INTO routing_catalog (user,publisher,app_id,event_id,signed_event) VALUES (?,?,?,?,?)',
    row.user,row.publisher,row.app_id,row.event_id,row.signed_event) !== 1) return fail('STORAGE_FAILURE');
  for (const row of defaults) if (await into.run('INSERT INTO routing_defaults (user,archetype,publisher,app_id) VALUES (?,?,?,?)',
    row.user,row.archetype,row.publisher,row.app_id) !== 1) return fail('STORAGE_FAILURE');
}

async function rememberRegistration(io: Access, user: string, check: () => void,
  verify: ReturnType<typeof createRowVerifier>, handler: CatalogHandler, payload: string): Promise<string[]> {
  const previous = await io.all<Row>('SELECT publisher, app_id, event_id, signed_event FROM routing_catalog WHERE user = ? AND publisher = ? AND app_id = ?', user, handler.publisher, handler.appId);
  if (previous.length > 1) return fail('CORRUPT_STORAGE');
  const old = previous[0];
  if (old?.event_id === handler.eventId && old.signed_event === payload) return [];
  const oldHandler = old ? await verify(user, old, check) : null;
  const roles = new Set((oldHandler?.roles ?? []).map(role => role.archetype));
  for (const role of handler.roles) roles.add(role.archetype);

  const stats = await io.all<{count: number; bytes: number; owner_count: number}>('SELECT count(*) AS count, COALESCE(sum(length(CAST(signed_event AS BLOB))), 0) AS bytes, COALESCE(sum(user = ?), 0) AS owner_count FROM routing_catalog', user);
  const stat = stats[0];
  if (stats.length !== 1 || !stat || !count(stat.count) || !count(stat.bytes) || !count(stat.owner_count) || stat.count > CATALOG_LIMITS.total || stat.owner_count > CATALOG_LIMITS.perIdentity || stat.bytes > CATALOG_LIMITS.bytes) return fail('CORRUPT_STORAGE');
  if ((!old && (stat.count >= CATALOG_LIMITS.total || stat.owner_count >= CATALOG_LIMITS.perIdentity)) ||
      stat.bytes - (old ? utf8Bytes(old.signed_event) : 0) + utf8Bytes(payload) > CATALOG_LIMITS.bytes) {
    if (handler.roles.length) return fail('QUOTA_EXCEEDED');
    // A non-handler can launch without occupying a routing slot. If an
    // update dropped its last role, retire the obsolete registration.
    if (old && await io.run('DELETE FROM routing_catalog WHERE user = ? AND publisher = ? AND app_id = ?', user, handler.publisher, handler.appId) !== 1) return fail('STORAGE_FAILURE');
    return [...roles];
  }
  if (await io.run('INSERT INTO routing_catalog (user, publisher, app_id, event_id, signed_event) VALUES (?, ?, ?, ?, ?) ON CONFLICT(user, publisher, app_id) DO UPDATE SET event_id = excluded.event_id, signed_event = excluded.signed_event', user, handler.publisher, handler.appId, handler.eventId, payload) !== 1) return fail('STORAGE_FAILURE');
  const saved = await io.all<Row>('SELECT publisher, app_id, event_id, signed_event FROM routing_catalog WHERE user = ? AND publisher = ? AND app_id = ?', user, handler.publisher, handler.appId);
  if (saved.length !== 1 || saved[0]!.signed_event !== payload || saved[0]!.event_id !== handler.eventId) return fail('STORAGE_FAILURE');
  const defaults = await io.all<{archetype: string}>('SELECT archetype FROM routing_defaults WHERE user = ? AND publisher = ? AND app_id = ?', user, handler.publisher, handler.appId);
  for (const {archetype} of defaults) {
    if (handler.roles.some(role => role.archetype === archetype)) continue;
    if (await io.run('DELETE FROM routing_defaults WHERE user = ? AND archetype = ?', user, archetype) !== 1) return fail('STORAGE_FAILURE');
    roles.add(archetype);
  }
  return [...roles];
}

/** App-owned catalog and explicit preferences; removal does not touch napplet data or artifacts. */
export async function openRoutingCatalog(sqlite: SQLiteModule, platform: 'android' | 'ios'): Promise<RoutingCatalog> {
  if (platform !== 'android' && platform !== 'ios') return fail('INVALID_INPUT');
  const db = await sqlite.openDatabaseAsync(ROUTING_DATABASE, DB_OPTIONS);
  const connection = createConnection(db);
  const verify = createRowVerifier();
  try {
    await configure(db, platform);
    await connection.transaction(() => connection.assertOpen(), async io => {
      const statements = await completed([io.all<Record<string,unknown>>('PRAGMA user_version'),io.all<Record<string,unknown>>(SCHEMA_SQL)]);
      const versions = statements[0]!;
      let objects = statements[1]!;
      if (versions.length !== 1) return fail('CORRUPT_STORAGE');
      if (versions[0]!.user_version === 0 && objects.length === 0) {
        await io.run(CATALOG); await io.run(DEFAULTS);
        await copyNamedCatalog(sqlite,io);
        await io.run('PRAGMA user_version = 2');
        objects = await io.all<Record<string,unknown>>(SCHEMA_SQL);
      } else if (versions[0]!.user_version !== 2) return fail('CORRUPT_STORAGE');
      if (!exactSchema(objects)) return fail('CORRUPT_STORAGE');
    });
  } catch (error) { await connection.abort(); throw error; }
  async function request<T>(owner: TrustedUser, options: RequestOptions | undefined, action: (io: Access, user: string, check: () => void) => Promise<T>): Promise<T> {
    const captured = identity(owner), lease = connection.lease(captured.active);
    try { return await lease.submit(options, check => connection.transaction(check, io => action(io, captured.user, check))); }
    finally { lease.revoke(); }
  }
  return Object.freeze({
    remember: async (owner: TrustedUser, artifact: VerifiedNappletArtifact, options?: RequestOptions) => {
      assertVerifiedArtifact(artifact);
      const handler = handlerFrom(artifact.manifest), payload = signedEvent(artifact.manifest);
      return request(owner, options, (io, user, check) => rememberRegistration(io, user, check, verify, handler, payload));
    },
    list: (owner: TrustedUser, options?: RequestOptions) => request(owner, options, (io, user, check) => read(io, user, check, verify)),
    inspect: (owner: TrustedUser, options?: RequestOptions) => request(owner, options, (io, user, check) => read(io, user, check, verify, false)),
    prefer: (owner: TrustedUser, archetypeInput: string, selected: Readonly<{ publisher: string; appId: string; eventId?: string }> | null, options?: RequestOptions) => {
      const reviewedEvent = selected?.eventId;
      const archetype = routingRole(archetypeInput), selectedKey = selected === null ? null : key(selected);
      return request(owner, options, async (io, user, check) => {
        if (selectedKey === null) { await io.run('DELETE FROM routing_defaults WHERE user = ? AND archetype = ?', user, archetype); return; }
        const snapshot = await read(io, user, check, verify);
        if (!snapshot.handlers.some(handler => handler.publisher === selectedKey.publisher && handler.appId === selectedKey.appId &&
          (reviewedEvent === undefined || handler.eventId === reviewedEvent) && handler.roles.some(role => role.archetype === archetype))) return fail('INVALID_INPUT');
        await writeDefault(io, user, archetype, selectedKey);
      });
    },
    importDefault: async (owner: TrustedUser, reviewed: ReviewedDefaultImport, options?: RequestOptions) => {
      const {current, target} = reviewed;
      const captured: ReviewedDefaultImport = {
        archetype: routingRole(reviewed.archetype),
        current: current === null ? null : key(current),
        target: target === null ? null : {...key(target), eventId: publicKey(target.eventId), version: publicKey(target.version)},
      };
      return request(owner, options, (io, user, check) => applyReviewedDefault(io, user, check, captured));
    },
    remove: (owner: TrustedUser, selected: Readonly<{ publisher: string; appId: string }>, options?: RequestOptions) => {
      const captured = key(selected);
      return request(owner, options, async (io, user) => {
        await io.run('DELETE FROM routing_catalog WHERE user = ? AND publisher = ? AND app_id = ?', user, captured.publisher, captured.appId);
        if ((await io.all('SELECT 1 FROM routing_catalog WHERE user = ? AND publisher = ? AND app_id = ?', user, captured.publisher, captured.appId)).length || (await io.all('SELECT 1 FROM routing_defaults WHERE user = ? AND publisher = ? AND app_id = ?', user, captured.publisher, captured.appId)).length) return fail('STORAGE_FAILURE');
      });
    },
    eraseUser: (user: string) => eraseUserRows(connection, user, ['routing_defaults', 'routing_catalog']),
    close: () => connection.close(),
  });
}
