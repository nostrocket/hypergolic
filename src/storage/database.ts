import {documentOperation,importDocument,type DocumentOwner} from '../files/documents.ts';
import { APP_OWNER_PREDICATE as OWNER, configure, schema, SHELL_DATABASE } from './schema.ts';
import {applyUpdateAccess, bindAccessGrants, type UpdateAccess} from './access-grants.ts';
import { decodeSnapshot, encodeSnapshot, identifier, publicKey, revision, text, utf8Bytes, version } from './codec.ts';
import { fail, LIMITS, sanitize, ShellStorageError, type AccessGrant, type Binding, type RequestOptions, type Scope, type SQLiteConnection, type SQLiteModule, type StringStorage, type TrustedApp, type TrustedRegistration, type TrustedUser } from './ports.ts';
import { replacePublishedNapplet, restoreWorkspace, samePublishedPin, snapshotWorkspace, type NappletDescriptor, type WorkspaceSnapshot } from '../shell/workspace.ts';
import {snapshotEventId} from '../napplets/published-identity.ts';
export { SHELL_DATABASE } from './schema.ts';
export interface WorkspaceRecord { readonly revision: number; readonly snapshot: WorkspaceSnapshot }
export interface WorkspaceStorage {
  load(options?: RequestOptions): Promise<WorkspaceRecord | null>;
  save(snapshot: WorkspaceSnapshot, expectedRevision: number | null, options?: RequestOptions & { update?: WorkspaceUpdate }): Promise<WorkspaceRecord>;
}
export interface WorkspaceUpdate {
  readonly previous: NappletDescriptor;
  readonly access?: UpdateAccess;
  readonly next: NappletDescriptor;
  readonly assertActive: () => void;
}
export interface UpdateReceipt {
  readonly receiptId: string; readonly fromVersion: string; readonly targetVersion: string;
  readonly rowCount: number; readonly byteCount: number; readonly workspaceRevision: number | null;
  readonly targetEventId: string | null;
}
export interface AcceptedUpdate {
  readonly fromVersion: string; readonly targetVersion: string; readonly targetEventId: string; readonly receiptId: string;
  /** Registry proves explicit acceptance, verified target, and all old generations frozen/revoked. */
  readonly assertFrozen: () => void;
}
export interface AppStorageControl {
  selectedVersion(options?: RequestOptions): Promise<string | null>;
  selectInitialVersion(version: string, options?: RequestOptions): Promise<void>;
  acceptUpdate(update: AcceptedUpdate, options?: RequestOptions): Promise<UpdateReceipt>;
  receipt(receiptId: string, options?: RequestOptions): Promise<UpdateReceipt | null>;
  readAccessGrant(options?: RequestOptions): Promise<AccessGrant | null>;
  replaceAccessGrant(domains: readonly string[], expectedRevision: number | null, options?: RequestOptions, supportReview?: string): Promise<AccessGrant>;
  revokeAccessGrant(expectedRevision: number, options?: RequestOptions): Promise<void>;
}
/** Trusted-shell factory. Never expose this object, binding/revoke controls or SQL to a napplet. */
type AppAuthorityChange = (owner: TrustedApp, applying: boolean) => void | Promise<void>;
export interface ShellDatabase {
  observeAppAuthority?(listener: AppAuthorityChange): () => void;
  sharedStorageUsage?(owner: TrustedRegistration): Promise<number>;
  importDocument?(owner: TrustedApp, name: string, bytes: Uint8Array): Promise<Record<string,unknown>>;
  document?(owner: DocumentOwner, input: Record<string, unknown>): Promise<Record<string, unknown>>;
  bindWorkspace(owner: TrustedUser): Binding<WorkspaceStorage>;
  bindStorage(registration: TrustedRegistration): Binding<StringStorage>;
  bindApp(owner: TrustedApp): Binding<AppStorageControl>;
  close(): Promise<void>;
}
import { createConnection, type StorageConnection, type Access, type Params } from './connection.ts';
type Check = () => void;
const VERSION = `${OWNER} AND version = ?`;
const NAMESPACE = `${VERSION} AND scope = ? AND instance = ?`;
const STRINGS = `SELECT key, value FROM saved_strings WHERE ${NAMESPACE} ORDER BY key COLLATE BINARY`;
const STATS = `SELECT count(*) AS count, COALESCE(sum(length(CAST(key AS BLOB)) + length(CAST(value AS BLOB))), 0) AS bytes FROM saved_strings WHERE ${NAMESPACE}`;
const safeCount = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
function scopeValue(value: unknown): Scope { if (value === undefined || value === 'shared') return 'shared'; if (value === 'instance') return value; return fail('INVALID_INPUT'); }
type Owner = [string, string, string];
function appParams(owner: TrustedApp): Owner { return [publicKey(owner.user), publicKey(owner.publisher), text(owner.appId, 1024)]; }
function liveFunction(value: unknown): Check { if (typeof value !== 'function') return fail('INVALID_INPUT'); return value as Check; }

async function retained(io: Access, owner: Params, aggregate: string): Promise<void> {
  await io.run('INSERT INTO app_versions (user, publisher, app, version) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING', ...owner, aggregate);
  const rows = await io.all(`SELECT version FROM app_versions WHERE ${VERSION}`, ...owner, aggregate);
  if (rows.length !== 1) fail('STORAGE_FAILURE');
}
async function namespace(io: Access, params: Params): Promise<{ key: string; value: string }[]> {
  const stats = await io.all<{ count: number; bytes: number }>(STATS, ...params);
  if (stats.length !== 1 || !safeCount(stats[0]!.count) || stats[0]!.count > LIMITS.keys || !safeCount(stats[0]!.bytes) || stats[0]!.bytes > LIMITS.namespaceBytes) return fail('CORRUPT_STORAGE');
  const rows = await io.all<{ key: string; value: string }>(STRINGS, ...params);
  try {
    let bytes = 0;
    const seen = new Set<string>();
    for (const row of rows) {
      text(row.key, LIMITS.keyBytes, true); text(row.value, LIMITS.valueBytes, true);
      if (seen.has(row.key)) fail('CORRUPT_STORAGE');
      seen.add(row.key); bytes += utf8Bytes(row.key) + utf8Bytes(row.value);
    }
    if (rows.length !== stats[0]!.count || bytes !== stats[0]!.bytes) fail('CORRUPT_STORAGE');
  } catch { return fail('CORRUPT_STORAGE'); }
  return rows;
}
async function readWorkspace(io: Access, user: string): Promise<WorkspaceRecord | null> {
  const rows = await io.all<{ revision: number; payload: string }>('SELECT revision, payload FROM workspaces WHERE user = ?', user);
  if (rows.length === 0) return null;
  if (rows.length !== 1) return fail('CORRUPT_STORAGE');
  try { return Object.freeze({ revision: revision(rows[0]!.revision), snapshot: decodeSnapshot(rows[0]!.payload) }); }
  catch { return fail('CORRUPT_STORAGE'); }
}
async function writeWorkspace(io: Access, user: string, payload: string, expected: number | null): Promise<WorkspaceRecord> {
  const current = await readWorkspace(io, user);
  if ((current?.revision ?? null) !== expected) return fail('CONFLICT');
  const next = expected === null ? 0 : revision(expected + 1);
  const changes = expected === null
    ? await io.run('INSERT INTO workspaces (user, revision, payload) VALUES (?, ?, ?)', user, next, payload)
    : await io.run('UPDATE workspaces SET revision = ?, payload = ? WHERE user = ? AND revision = ?', next, payload, user, expected);
  if (changes !== 1) return fail('STORAGE_FAILURE');
  return Object.freeze({ revision: next, snapshot: decodeSnapshot(payload) });
}
async function selection(io: Access, owner: Params): Promise<string | null> {
  const rows = await io.all<{ version: string }>(`SELECT version FROM selected_versions WHERE ${OWNER}`, ...owner);
  if (rows.length === 0) return null;
  if (rows.length !== 1) return fail('CORRUPT_STORAGE');
  try { return version(rows[0]!.version); } catch { return fail('CORRUPT_STORAGE'); }
}
async function receipt(io: Access, owner: Params, id: string): Promise<UpdateReceipt | null> {
  const rows = await io.all<{ receipt: string; previous_version: string; version: string; row_count: number; byte_count: number; workspace_revision: number | null; target_event_id: string | null }>(`SELECT receipt, previous_version, version, row_count, byte_count, workspace_revision, target_event_id FROM update_receipts WHERE ${OWNER} AND receipt = ?`, ...owner, id);
  if (rows.length === 0) return null;
  if (rows.length !== 1) return fail('CORRUPT_STORAGE');
  const row = rows[0]!;
  try {
    identifier(row.receipt); version(row.previous_version); version(row.version);
    if (row.receipt !== id || row.previous_version === row.version || !safeCount(row.row_count) || !safeCount(row.byte_count)) fail('CORRUPT_STORAGE');
    if (row.workspace_revision !== null) revision(row.workspace_revision);
    if (row.target_event_id !== null) publicKey(row.target_event_id);
  } catch { return fail('CORRUPT_STORAGE'); }
  return Object.freeze({ receiptId: row.receipt, fromVersion: row.previous_version, targetVersion: row.version, rowCount: row.row_count, byteCount: row.byte_count, workspaceRevision: row.workspace_revision, targetEventId: row.target_event_id });
}
function bindWorkspace(connection: StorageConnection, owner: TrustedUser, notify: AppAuthorityChange): Binding<WorkspaceStorage> {
  const { lease, access, transaction } = connection;
  const user = publicKey(owner.user), binding = lease(liveFunction(owner.assertActive));
  return Object.freeze({ revoke: binding.revoke, port: Object.freeze({
    load: (options?: RequestOptions) => binding.submit(options, check => readWorkspace(access(check), user)),
    save: (value: WorkspaceSnapshot, expectedRevision: number | null, options?: RequestOptions & { update?: WorkspaceUpdate }) => {
      const payload = encodeSnapshot(value), expected = expectedRevision === null ? null : revision(expectedRevision);
      const update = options?.update;
      if (!update) return binding.submit(options, check => transaction(check, io => writeWorkspace(io, user, payload, expected)));
      const save = () => binding.submit(options, async check => {
        const active = () => { check(); update.assertActive(); };
        try {
          return await transaction(active, io => savePublishedUpdate(io, user, payload, expected, update));
        } catch (error) {
          // Cancellation can race the COMMIT acknowledgement. Reconcile against the exact durable replacement.
          const saved = await readWorkspace(access(check), user);
          if (!saved || expected === null || saved.revision !== expected + 1 || encodeSnapshot(saved.snapshot) !== payload) throw error;
          return saved;
        }
      });
      if (!update.access?.replacement) return save();
      const app = {user, publisher: update.previous.publisher, appId: update.previous.appId, assertActive: update.assertActive};
      update.assertActive();
      const observers = notify(app, true);
      return observers ? observers.then(save).finally(() => notify(app, false)) : save();
    },
  }) });
}
function bindStorage(connection: StorageConnection, registration: TrustedRegistration, validated: Map<string, string>): Binding<StringStorage> {
  const { lease, transaction } = connection;
  const owner = appParams(registration), aggregate = version(registration.version), instance = identifier(registration.instanceId);
  const binding = lease(liveFunction(registration.assertActive));
  function request<T>(scope: Scope | undefined, options: RequestOptions | undefined, action: (io: Access, params: Params, rows: { key: string; value: string }[]) => Promise<T>): Promise<T> {
    const selectedScope = scopeValue(scope), params = [...owner, aggregate, selectedScope, selectedScope === 'instance' ? instance : ''];
    return binding.submit(options, check => transaction(check, async io => {
      await retained(io, owner, aggregate);
      const rows = await namespace(io, params);
      return action(io, params, rows);
    }));
  }
  // data_version tracks other connections. total_changes() also covers this
  // connection's writes, including migrations and writes through other bindings.
  async function dataVersion(io: Access): Promise<string> {
    const rows = await io.all<{data_version: number; changes: number}>(
      'SELECT data_version, total_changes() AS changes FROM pragma_data_version');
    const row = rows[0];
    if (rows.length !== 1 || !row || !safeCount(row.data_version) || !safeCount(row.changes)) return fail('CORRUPT_STORAGE');
    return row.data_version + '/' + row.changes;
  }
  function read<T>(scope: Scope | undefined, options: RequestOptions | undefined, select: (io: Access, params: Params) => Promise<T>) {
    const selected = scopeValue(scope);
    const params = [...owner, aggregate, selected, selected === 'instance' ? instance : ''];
    const namespaceKey = JSON.stringify(params);
    return binding.submit(options, async check => {
      const io = connection.access(check);
      const before = await dataVersion(io);
      if (validated.get(namespaceKey) === before) {
        const result = await select(io, params);
        if (await dataVersion(io) === before) return result;
      }
      const fresh = await transaction(check, async locked => {
        await retained(locked, owner, aggregate);
        await namespace(locked, params);
        return {version: await dataVersion(locked), value: await select(locked, params)};
      });
      if (validated.size >= LIMITS.totalRequests && !validated.has(namespaceKey)) validated.clear();
      validated.set(namespaceKey, fresh.version);
      return fresh.value;
    });
  }
  return Object.freeze({ revoke: binding.revoke, port: Object.freeze({
    get: (key: string, scope?: Scope, options?: RequestOptions) => {
      const selectedKey = text(key, LIMITS.keyBytes, true);
      return read(scope, options, async (io, params) => {
        const rows = await io.all<{value: string}>(`SELECT value FROM saved_strings WHERE ${NAMESPACE} AND key = ?`, ...params, selectedKey);
        if (rows.length > 1) return fail('CORRUPT_STORAGE');
        return rows.length ? rows[0]!.value : null;
      });
    },
    keys: (scope?: Scope, options?: RequestOptions) => read(scope, options, async (io, params) => {
      const rows = await io.all<{key: string}>(`SELECT key FROM saved_strings WHERE ${NAMESPACE} ORDER BY key COLLATE BINARY`, ...params);
      return Object.freeze(rows.map(row => row.key));
    }),
    set: (key: string, value: string, scope?: Scope, options?: RequestOptions) => {
      const selectedKey = text(key, LIMITS.keyBytes, true), selectedValue = text(value, LIMITS.valueBytes, true);
      return request(scope, options, async (io, params, rows) => {
        // A value must still fit when the JSON reply is embedded in the native envelope.
        if (selectedValue.length > 256 * 1024 &&
            utf8Bytes(JSON.stringify(JSON.stringify(selectedValue))) > 2 * 1024 * 1024 - 16 * 1024) fail('QUOTA_EXCEEDED');
        const others = rows.filter(row => row.key !== selectedKey);
        const bytes = others.reduce((total, row) => total + utf8Bytes(row.key) + utf8Bytes(row.value), 0) + utf8Bytes(selectedKey) + utf8Bytes(selectedValue);
        if (others.length + 1 > LIMITS.keys || bytes > LIMITS.namespaceBytes) fail('QUOTA_EXCEEDED');
        const changed = await io.run('INSERT INTO saved_strings (user, publisher, app, version, scope, instance, key, value) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (user, publisher, app, version, scope, instance, key) DO UPDATE SET value = excluded.value', ...params, selectedKey, selectedValue);
        if (changed !== 1) fail('STORAGE_FAILURE');
      });
    },
    remove: (key: string, scope?: Scope, options?: RequestOptions) => {
      const selectedKey = text(key, LIMITS.keyBytes, true);
      return request(scope, options, async (io, params, rows) => {
        const changed = await io.run(`DELETE FROM saved_strings WHERE ${NAMESPACE} AND key = ?`, ...params, selectedKey);
        if (changed !== (rows.some(row => row.key === selectedKey) ? 1 : 0)) fail('STORAGE_FAILURE');
      });
    },
  }) });
}
async function copyVersion(io: Access, owner: Params, from: string, target: string): Promise<{ rowCount: number; byteCount: number }> {
  const namespaces = await io.all<{ scope: string; instance: string; count: number; bytes: number }>(`SELECT scope, instance, count(*) AS count, sum(length(CAST(key AS BLOB)) + length(CAST(value AS BLOB))) AS bytes FROM saved_strings WHERE ${VERSION} GROUP BY scope, instance`, ...owner, from);
  let rowCount = 0, byteCount = 0;
  for (const item of namespaces) {
    try {
      const scope = scopeValue(item.scope);
      if (scope === 'shared' ? item.instance !== '' : identifier(item.instance) !== item.instance) fail('CORRUPT_STORAGE');
      if (!safeCount(item.count) || item.count > LIMITS.keys || !safeCount(item.bytes) || item.bytes > LIMITS.namespaceBytes) fail('CORRUPT_STORAGE');
      rowCount += item.count; byteCount += item.bytes;
      if (!safeCount(rowCount) || !safeCount(byteCount)) fail('CORRUPT_STORAGE');
    } catch { return fail('CORRUPT_STORAGE'); }
  }
  const changed = await io.run(`INSERT INTO saved_strings (user, publisher, app, version, scope, instance, key, value) SELECT user, publisher, app, ?, scope, instance, key, value FROM saved_strings WHERE ${VERSION}`, target, ...owner, from);
  if (changed !== rowCount) fail('STORAGE_FAILURE');
  // Check both directions in one SQLite statement; no parallel work on the transaction connection.
  const difference = await io.all(`WITH original AS (SELECT scope, instance, key, value FROM saved_strings WHERE ${VERSION}), copied AS (SELECT scope, instance, key, value FROM saved_strings WHERE ${VERSION}) SELECT * FROM (SELECT * FROM original EXCEPT SELECT * FROM copied) UNION ALL SELECT * FROM (SELECT * FROM copied EXCEPT SELECT * FROM original) LIMIT 1`, ...owner, from, ...owner, target);
  if (difference.length !== 0) fail('STORAGE_FAILURE');
  return { rowCount, byteCount };
}
type UpdateTarget = { owner: Owner; from: string; target: string; targetEventId: string; id: string };
async function applyUpdate(io: Access, plan: UpdateTarget): Promise<UpdateReceipt> {
  const { owner, from, target, targetEventId, id } = plan;
  const [user, publisher, appId] = owner;
  const existing = await receipt(io, owner, id);
  if (existing && (existing.fromVersion !== from || existing.targetVersion !== target || existing.targetEventId !== targetEventId)) fail('CONFLICT');
  const selected = await selection(io, owner);
  if (existing !== null) {
    if (selected !== target) fail('CONFLICT');
    return existing;
  }
  if (selected !== from) fail('SELECTION_MISMATCH');
  if ((await io.all(`SELECT version FROM app_versions WHERE ${VERSION}`, ...owner, target)).length !== 0) fail('TARGET_RETAINED');
  const workspace = await readWorkspace(io, user);
  let workspaceRevision = workspace?.revision ?? null;
  if (workspace) {
    let changed = false;
    const sessions = workspace.snapshot.sessions.map(item => {
      if (item.publisher !== publisher || item.appId !== appId || item.source !== 'published') return item;
      if (item.version !== from) return fail('CONFLICT');
      const next = { ...item, version: target, eventId: targetEventId };
      delete next.legacyReadOnly;
      delete next.legacyReadOnlyUser;
      changed = true; return next;
    });
    if (changed) workspaceRevision = (await writeWorkspace(io, user, encodeSnapshot({ ...workspace.snapshot, sessions }), workspace.revision)).revision;
  }
  await retained(io, owner, target);
  const counts = await copyVersion(io, owner, from, target);
  if (await io.run(`UPDATE selected_versions SET version = ? WHERE ${OWNER} AND version = ?`, target, ...owner, from) !== 1) fail('STORAGE_FAILURE');
  if (await io.run('INSERT INTO update_receipts (user, publisher, app, receipt, previous_version, version, row_count, byte_count, workspace_revision, target_event_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', ...owner, id, from, target, counts.rowCount, counts.byteCount, workspaceRevision, targetEventId) !== 1) fail('STORAGE_FAILURE');
  return Object.freeze({ receiptId: id, fromVersion: from, targetVersion: target, ...counts, workspaceRevision, targetEventId });
}
async function savePublishedUpdate(io: Access, user: string, payload: string, expected: number | null,
  {previous, next, access}: WorkspaceUpdate): Promise<WorkspaceRecord> {
  const current = await readWorkspace(io, user);
  if (!current || current.revision !== expected) return fail('CONFLICT');
  const workspace = restoreWorkspace(current.snapshot);
  const selected = workspace.sessions.find(item => item.id === previous.id) ??
    workspace.pins?.find(item => item.id === previous.id);
  if (!selected || !samePublishedPin(selected, previous)) return fail('CONFLICT');
  const sameApp = (item: typeof selected) => item.source === 'published' && item.publisher === previous.publisher && item.appId === previous.appId;
  if (workspace.sessions.some(item => sameApp(item) && item.id !== previous.id) ||
      workspace.pins?.some(item => sameApp(item) && (item.eventId !== previous.eventId || item.version !== previous.version))) return fail('CONFLICT');
  const replacement = replacePublishedNapplet(workspace, previous.id, next);
  if (encodeSnapshot(snapshotWorkspace(replacement)) !== payload) return fail('CONFLICT');
  const owner = [user, publicKey(previous.publisher), text(previous.appId, 1024)];
  const from = version(previous.version), target = version(next.version);
  if (access) await applyUpdateAccess(io, owner, access);
  const prior = await selection(io, owner);
  // Opening a fresh pin after closing and unpinning an older revision can leave an old selection.
  // Use the sole persisted card or, when closed, the exact Home pin as the migration source.
  await retained(io, owner, from);
  if (prior !== null && prior !== from &&
      await io.run(`UPDATE selected_versions SET version = ? WHERE ${OWNER} AND version = ?`, from, ...owner, prior) !== 1) return fail('CONFLICT');
  if (prior === null) {
    await io.run('INSERT INTO selected_versions (user, publisher, app, version) VALUES (?, ?, ?, ?)', ...owner, from);
  }
  if (from !== target) {
    if ((await io.all(`SELECT version FROM app_versions WHERE ${VERSION}`, ...owner, target)).length) return fail('TARGET_RETAINED');
    await retained(io, owner, target);
    const counts = await copyVersion(io, owner, from, target);
    if (await io.run(`UPDATE selected_versions SET version = ? WHERE ${OWNER} AND version = ?`, target, ...owner, from) !== 1) return fail('CONFLICT');
    await io.run('INSERT INTO update_receipts (user, publisher, app, receipt, previous_version, version, row_count, byte_count, workspace_revision, target_event_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      ...owner, next.id, from, target, counts.rowCount, counts.byteCount, current.revision + 1, publicKey(next.eventId));
  }
  // Native sessions get a fresh ID. Move the copied instance rows to the ID the replacement will actually use.
  await io.run(`UPDATE saved_strings SET instance = ? WHERE ${NAMESPACE}`, identifier(next.id), ...owner, target, 'instance', identifier(previous.id));
  return writeWorkspace(io, user, payload, expected);
}

async function recoverUpdate(io: Access, plan: UpdateTarget): Promise<UpdateReceipt> {
  const { owner, id, from, target } = plan;
  let actual: UpdateReceipt | null, selected: string | null;
  try {
    actual = await receipt(io, owner, id);
    selected = await selection(io, owner);
  } catch (error) {
    if (error instanceof ShellStorageError && ['REVOKED', 'CANCELLED'].includes(error.code)) throw error;
    return fail('STORAGE_INDETERMINATE');
  }
  if (actual?.fromVersion === from && actual.targetVersion === target && actual.targetEventId === plan.targetEventId && selected === target) return actual;
  if (actual === null && selected === from) return fail('STORAGE_FAILURE');
  return fail('STORAGE_INDETERMINATE');
}
function bindApp(connection: StorageConnection, context: TrustedApp, notify: AppAuthorityChange): Binding<AppStorageControl> {
  const { lease, transaction, access } = connection;
  const owner = appParams(context);
  const binding = lease(liveFunction(context.assertActive));
  const change = <T>(action: () => Promise<T>): Promise<T> => {
    context.assertActive();
    const observers = notify(context,true);
    if (!observers) return action();
    return observers.then(action).finally(() => notify(context,false));
  };
  return Object.freeze({ revoke: binding.revoke, port: Object.freeze({
    selectedVersion: (options?: RequestOptions) => binding.submit(options, check => selection(access(check), owner)),
    receipt: (id: string, options?: RequestOptions) => {
      const selectedId = identifier(id);
      return binding.submit(options, check => receipt(access(check), owner, selectedId));
    },
    ...bindAccessGrants(connection, binding, owner, change),
    selectInitialVersion: (value: string, options?: RequestOptions) => {
      const aggregate = version(value);
      return binding.submit(options, check => transaction(check, async io => {
        const selected = await selection(io, owner);
        if (selected !== null && selected !== aggregate) fail('SELECTION_MISMATCH');
        await retained(io, owner, aggregate);
        if (selected === null && await io.run('INSERT INTO selected_versions (user, publisher, app, version) VALUES (?, ?, ?, ?)', ...owner, aggregate) !== 1) fail('STORAGE_FAILURE');
      }));
    },
    acceptUpdate: (update: AcceptedUpdate, options?: RequestOptions) => {
      const from = version(update.fromVersion), target = version(update.targetVersion), targetEventId = publicKey(update.targetEventId), id = identifier(update.receiptId), assertFrozen = liveFunction(update.assertFrozen);
      if (from === target || snapshotEventId(owner[2])) fail('INVALID_INPUT');
      return change(() => binding.submit(options, async check => {
        function authorized(): void { check(); try { assertFrozen(); } catch { fail('REVOKED'); } }
        const plan = { owner, from, target, targetEventId, id };
        try { return await transaction(authorized, io => applyUpdate(io, plan)); }
        catch (error) {
          if (!(error instanceof ShellStorageError) || error.code !== 'STORAGE_INDETERMINATE') throw error;
          authorized();
          return recoverUpdate(access(authorized), plan);
        }
      }));
    },
  }) });
}
export async function openShellDatabase(sqlite: SQLiteModule, platform: 'android' | 'ios'): Promise<ShellDatabase> {
  if (platform !== 'android' && platform !== 'ios') return fail('STORAGE_FAILURE');
  let db: SQLiteConnection;
  try { db = await sqlite.openDatabaseAsync(SHELL_DATABASE, { useNewConnection: true, enableChangeListener: false }); }
  catch { return fail('STORAGE_FAILURE'); }
  const connection = createConnection(db);
  try {
    await configure(db, platform);
    await connection.transaction(connection.assertOpen, async () => schema(db));
  } catch (error) { await connection.abort(); throw sanitize(error); }
  const validated = new Map<string, string>();
  const authorityListeners = new Set<AppAuthorityChange>();
  const notifyAuthority: AppAuthorityChange = (owner, applying) => {
    if (authorityListeners.size) return Promise.all([...authorityListeners].map(listener => listener(owner, applying))).then(() => {});
  };
  return Object.freeze({
    observeAppAuthority(listener: AppAuthorityChange) {
      authorityListeners.add(listener);
      return () => { authorityListeners.delete(listener); };
    },
    bindWorkspace: (owner: TrustedUser) => {
      validated.clear();
      return bindWorkspace(connection, owner, notifyAuthority);
    },
    importDocument: (owner: TrustedApp, name: string, bytes: Uint8Array) => {
      appParams(owner);
      const binding = connection.lease(owner.assertActive);
      return binding.submit(undefined, check => connection.transaction(check, io => importDocument(io,owner,name,bytes))).finally(binding.revoke);
    },
    document: (owner: DocumentOwner, input: Record<string, unknown>) => {
      appParams(owner);
      const binding = connection.lease(owner.assertActive);
      return binding.submit(undefined, check => connection.transaction(check, io => documentOperation(io,owner,input))).finally(binding.revoke);
    },
    sharedStorageUsage(owner: TrustedRegistration) {
      const params = [...appParams(owner), version(owner.version), 'shared', ''];
      const binding = connection.lease(liveFunction(owner.assertActive));
      return binding.submit(undefined, async check => {
        const rows = await connection.access(check).all<{count: number; bytes: number}>(STATS, ...params);
        const row = rows[0];
        if (rows.length !== 1 || !row || !safeCount(row.count) || row.count > LIMITS.keys ||
            !safeCount(row.bytes) || row.bytes > LIMITS.namespaceBytes) return fail('CORRUPT_STORAGE');
        return row.bytes;
      }).finally(binding.revoke);
    },
    bindStorage: (owner: TrustedRegistration) => bindStorage(connection, owner, validated),
    bindApp: (owner: TrustedApp) => bindApp(connection, owner, notifyAuthority),
    close: () => { validated.clear(); authorityListeners.clear(); return connection.close(); },
  });
}
