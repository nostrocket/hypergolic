import {createConnection, type Access} from '../storage/connection.ts';
import {eraseUserRows} from '../storage/erase.ts';
import {configure} from '../storage/schema.ts';
import {fail, type SQLiteModule} from '../storage/ports.ts';
import {publicKey, text, utf8Bytes} from '../storage/codec.ts';
import {captureDeliveryRecord, deliveryKey, deliveryScope, type DeliveryOwner, type DeliveryRecord, type DeliveryScope} from './delivery-contract.ts';

export const OUTBOX_DELIVERY_DATABASE = 'hypergolic-outbox-delivery-v1.db';
const TABLE = 'CREATE TABLE deliveries (user TEXT NOT NULL, publisher TEXT NOT NULL, app TEXT NOT NULL, delivery TEXT NOT NULL, payload TEXT NOT NULL CHECK (length(CAST(payload AS BLOB)) <= 65536), PRIMARY KEY (user, publisher, app, delivery)) WITHOUT ROWID';
const APPLICATION = 'user = ? AND publisher = ? AND app = ?';
const MATCH = APPLICATION + ' AND delivery = ?';
const FIELDS = 'user, publisher, app, delivery, payload';
const LIMIT = 128;
const RETAIN_MS = 7 * 24 * 60 * 60_000;
type Stored = {user: string; publisher: string; app: string; delivery: string; payload: string};
type Active = () => void;

function decode(row: Stored): DeliveryRecord {
  try {
    if (typeof row.payload !== 'string' || utf8Bytes(row.payload) > 65_536) return fail('CORRUPT_STORAGE');
    const record = captureDeliveryRecord(JSON.parse(row.payload) as DeliveryRecord);
    const key = deliveryKey(record.owner);
    if (key[0] !== row.user || key[1] !== row.publisher || key[2] !== row.app || key[3] !== row.delivery) return fail('CORRUPT_STORAGE');
    return record;
  } catch { return fail('CORRUPT_STORAGE'); }
}
async function read(io: Access, scope: DeliveryScope) {
  const rows = await io.all<Stored>(`SELECT ${FIELDS} FROM deliveries WHERE ${MATCH}`, ...deliveryKey(scope));
  if (rows.length > 1) return fail('CORRUPT_STORAGE');
  return rows[0] ? decode(rows[0]) : null;
}
async function cancelApplication(io: Access, owner: readonly [string, string, string]): Promise<void> {
  const rows = await io.all<Stored>(`SELECT ${FIELDS} FROM deliveries WHERE ${APPLICATION} LIMIT 129`, ...owner);
  if (rows.length > LIMIT) return fail('CORRUPT_STORAGE');
  const pending = new Map<string, string>();
  for (const row of rows) {
    const prior = decode(row);
    if (prior.next === null) continue;
    const cancelled = captureDeliveryRecord({...prior, cancelled:true, next:null, revision:prior.revision + 1});
    pending.set(row.delivery, JSON.stringify(cancelled));
  }
  if (!pending.size) return;
  const ids = [...pending.keys()];
  // The journal has at most 128 entries. The whole batch occupies one storage lease.
  const branch = ids.map(() => 'WHEN ? THEN ?').join(' ');
  const selection = APPLICATION + ' AND delivery IN (' + ids.map(() => '?').join(', ') + ')';
  const changes = await io.run(`UPDATE deliveries SET payload = CASE delivery ${branch} ELSE payload END WHERE ${selection}`,
    ...[...pending].flat(), ...owner, ...ids);
  if (changes !== pending.size) return fail('STORAGE_FAILURE');
  const saved = await io.all<Stored>(`SELECT ${FIELDS} FROM deliveries WHERE ${selection}`, ...owner, ...ids);
  if (saved.length !== pending.size || saved.some(row => pending.get(row.delivery) !== row.payload)) return fail('STORAGE_FAILURE');
}
async function makeRoomForDelivery(io: Access, created: number): Promise<void> {
  const stored = await io.all<Stored>(`SELECT ${FIELDS} FROM deliveries LIMIT 129`);
  if (stored.length > LIMIT) return fail('CORRUPT_STORAGE');
  let count = stored.length;
  let oldestFinished: DeliveryRecord | undefined;
  for (const row of stored) {
    const prior = decode(row);
    if (prior.created + RETAIN_MS > created) {
      if (prior.next === null && (!oldestFinished || prior.created < oldestFinished.created)) oldestFinished = prior;
      continue;
    }
    if (await io.run(`DELETE FROM deliveries WHERE ${MATCH}`, ...deliveryKey(prior.owner)) !== 1) return fail('STORAGE_FAILURE');
    count--;
  }
  if (count >= LIMIT) {
    if (!oldestFinished) return fail('QUOTA_EXCEEDED');
    if (await io.run(`DELETE FROM deliveries WHERE ${MATCH}`, ...deliveryKey(oldestFinished.owner)) !== 1) return fail('STORAGE_FAILURE');
  }
}
export type DeliveryStore = Awaited<ReturnType<typeof openDeliveryStore>>;

/** App-only journal. Durable commit and exact readback must succeed before an approved send. */
export async function openDeliveryStore(sqlite: SQLiteModule, platform: 'android' | 'ios') {
  const db = await sqlite.openDatabaseAsync(OUTBOX_DELIVERY_DATABASE, {useNewConnection: true, enableChangeListener: false});
  const conn = createConnection(db);
  try {
    await configure(db, platform);
    await conn.transaction(conn.assertOpen, async io => {
      const [versions, objects] = await Promise.all([
        io.all<{user_version: number}>('PRAGMA user_version'),
        io.all<{type: string; name: string; sql: string}>("SELECT type, name, sql FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' ORDER BY name"),
      ]);
      if (versions.length !== 1) return fail('CORRUPT_STORAGE');
      if (versions[0]!.user_version === 0 && objects.length === 0) {
        await db.execAsync(TABLE);
        await db.execAsync('PRAGMA user_version = 1');
      } else if (versions[0]!.user_version !== 1 || objects.length !== 1 || objects[0]!.type !== 'table' ||
        objects[0]!.name !== 'deliveries' || objects[0]!.sql !== TABLE) return fail('CORRUPT_STORAGE');
    });
  } catch (error) {
    await conn.abort();
    throw error;
  }
  async function access<T>(active: Active, action: (io: Access) => Promise<T>): Promise<T> {
    const lease = conn.lease(active);
    try { return await lease.submit(undefined, check => action(conn.access(check))); }
    finally { lease.revoke(); }
  }
  async function transaction<T>(active: Active, action: (io: Access) => Promise<T>): Promise<T> {
    const lease = conn.lease(active);
    try { return await lease.submit(undefined, check => conn.transaction(check, action)); }
    finally { lease.revoke(); }
  }
  return Object.freeze({
    read(scope: DeliveryScope, active: Active) {
      const captured = deliveryScope(scope);
      return access(active, io => read(io, captured));
    },
    findPublication(owner: DeliveryOwner, eventId: string, active: Active) {
      const params = [publicKey(owner.user), publicKey(owner.publisher), text(owner.appId, 1024),
        publicKey(owner.version), publicKey(eventId)];
      return access(active, async io => {
        // A second review could have selected different required inboxes for identical signed bytes.
        const rows = await io.all<Stored>(`SELECT ${FIELDS} FROM deliveries WHERE ${APPLICATION}
          AND json_extract(payload, '$.owner.version') = ? AND json_extract(payload, '$.event.id') = ? LIMIT 2`, ...params);
        if (rows.length === 0) return undefined;
        if (rows.length !== 1) return null;
        const row = decode(rows[0]!);
        return row.owner.version === owner.version && row.event.id === eventId ? row : null;
      });
    },
    forAccount(account: string, active: Active) {
      const user = publicKey(account);
      return access(active, async io => {
        const rows = await io.all<Stored>(`SELECT ${FIELDS} FROM deliveries WHERE user = ? LIMIT 129`, user);
        if (rows.length > LIMIT) return fail('CORRUPT_STORAGE');
        return rows.map(decode);
      });
    },
    save(record: DeliveryRecord, previous: number | null, active: Active) {
      const captured = captureDeliveryRecord(record);
      const wire = JSON.stringify(captured);
      return transaction(active, async io => {
        const current = await read(io, captured.owner);
        if (previous === null) {
          if (current || captured.revision !== 0) return fail('CONFLICT');
          await makeRoomForDelivery(io,captured.created);
          if (await io.run('INSERT INTO deliveries (user, publisher, app, delivery, payload) VALUES (?, ?, ?, ?, ?)',
            ...deliveryKey(captured.owner), wire) !== 1) return fail('STORAGE_FAILURE');
        } else {
          if (!current || current.revision !== previous || captured.revision !== previous + 1) return fail('CONFLICT');
          const immutable = (row: DeliveryRecord) => JSON.stringify([
            row.owner,row.requestHash,row.grantRevision,row.vaultId,row.vaultRevision,row.created,row.event,row.destinations,row.required,
          ]);
          if (immutable(current) !== immutable(captured)) return fail('INVALID_INPUT');
          if (await io.run(`UPDATE deliveries SET payload = ? WHERE ${MATCH}`, wire, ...deliveryKey(captured.owner)) !== 1) return fail('STORAGE_FAILURE');
        }
        const saved = await read(io, captured.owner);
        if (!saved || JSON.stringify(saved) !== wire) return fail('STORAGE_FAILURE');
        return saved;
      });
    },
    cancelApplication(owner: Pick<DeliveryOwner, 'user' | 'publisher' | 'appId'>, active: Active) {
      const identity = [publicKey(owner.user), publicKey(owner.publisher), text(owner.appId,1024)] as const;
      return transaction(active, io => cancelApplication(io, identity));
    },
    eraseUser: (user: string) => eraseUserRows(conn, user, ['deliveries']),
    close: conn.close,
  });
}
