import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { classifyResourceBytes } from '../resources/resource-mime.ts';
import { createConnection, type Access } from '../storage/connection.ts';
import type { SQLiteModule } from '../storage/sqlite.ts';
import type { PublishedLaunchIcon } from './verified-launch-metadata.ts';

export const LAUNCH_ICON_DATABASE = 'hypergolic-launch-icons-v1.db';
export const MAX_ICON_BYTES = 768 * 1024;
export const ICON_IDLE_MS = 30 * 24 * 60 * 60 * 1000;
const USER_BYTES = 16 * 1024 * 1024;
const TOTAL_BYTES = USER_BYTES * 2;
const schema = `CREATE TABLE artwork (
  owner TEXT NOT NULL CHECK(length(owner)=64),
  content TEXT NOT NULL CHECK(length(content)<=80),
  touched INTEGER NOT NULL,
  body BLOB NOT NULL CHECK(typeof(body)='blob' AND length(body) BETWEEN 1 AND ${MAX_ICON_BYTES}),
  UNIQUE(owner,content))`;

export function matchesArtwork(icon: PublishedLaunchIcon, bytes: Uint8Array): boolean {
  try {
    return bytes instanceof Uint8Array && bytes.length > 0 && bytes.length <= MAX_ICON_BYTES &&
      classifyResourceBytes(bytes) === icon.mime && bytesToHex(sha256(bytes)) === icon.hash;
  } catch { return false; }
}
export const artworkKey = (icon: PublishedLaunchIcon) => icon.mime + ':' + icon.hash;

async function initialize(io: Access) {
  const rows = await io.all<{sql: string}>("SELECT sql FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%'");
  if (!rows.length) await io.run(schema);
  else if (rows.length !== 1 || rows[0]!.sql !== schema) throw new Error('Artwork cache unavailable');
}

async function open(sqlite: SQLiteModule) {
  const db = await sqlite.openDatabaseAsync(LAUNCH_ICON_DATABASE, {useNewConnection: true, enableChangeListener: false});
  const connection = createConnection(db);
  try {
    await db.execAsync('PRAGMA busy_timeout = 500');
    await db.execAsync('PRAGMA trusted_schema = OFF');
    await db.execAsync('PRAGMA secure_delete = ON');
    await connection.lease(() => {}).submit(undefined, check => connection.transaction(check, initialize));
    return connection;
  } catch {
    await connection.abort();
    return undefined;
  }
}

/** Only signed content is stored. No mirror, account secret or decoded thumbnail is persisted. */
export function createLaunchIconDisk(sqlite: SQLiteModule) {
  const storage = open(sqlite).catch(() => undefined);
  const pending = new Set<Promise<unknown>>();
  function run<T>(current: () => boolean, work: (io: Access) => Promise<T>) {
    const job = execute(current, work);
    pending.add(job);
    return job.finally(() => pending.delete(job));
  }
  async function execute<T>(current: () => boolean, work: (io: Access) => Promise<T>) {
    try {
      const connection = await storage;
      if (!connection) return;
      const lease = connection.lease(() => { if (!current()) throw new Error('Artwork expired'); });
      return await lease.submit(undefined, check => connection.transaction(check, work));
    } catch { return undefined; } // Disk pressure or an interrupted write must not block launch.
  }
  function retain(owner: string, contents: readonly string[], current: () => boolean, accounts?: readonly string[]) {
    return run(current, async io => {
      const now = Date.now();
      await io.run('DELETE FROM artwork WHERE touched < ? OR touched > ?', now - ICON_IDLE_MS, now);
      if (accounts?.includes(owner)) {
        const slots = accounts.map(() => '?').join(',');
        await io.run('DELETE FROM artwork WHERE owner NOT IN (' + slots + ')', ...accounts);
      }
      const filter = contents.length ? ' AND content NOT IN (' + contents.map(() => '?').join(',') + ')' : '';
      await io.run('DELETE FROM artwork WHERE owner=?' + filter, owner, ...contents);
    });
  }
  function read(owner: string, icon: PublishedLaunchIcon, current: () => boolean) {
    const key = artworkKey(icon);
    return run(current, async io => {
      const [row] = await io.all<{body: Uint8Array; touched: number}>(
        'SELECT body,touched FROM artwork WHERE owner=? AND content=? AND length(body)<=?', owner, key, MAX_ICON_BYTES);
      if (!row) return;
      const now = Date.now();
      if (!Number.isSafeInteger(row.touched) || row.touched < now - ICON_IDLE_MS || row.touched > now || !matchesArtwork(icon, row.body)) {
        await io.run('DELETE FROM artwork WHERE owner=? AND content=?', owner, key);
        return;
      }
      if (now - row.touched >= 60_000) await io.run('UPDATE artwork SET touched=? WHERE owner=? AND content=?', now, owner, key);
      return row.body;
    });
  }
  function put(owner: string, icon: PublishedLaunchIcon, bytes: Uint8Array, current: () => boolean) {
    return run(current, async io => {
      await io.run('INSERT OR REPLACE INTO artwork(owner,content,touched,body) VALUES(?,?,?,?)', owner, artworkKey(icon), Date.now(), bytes);
      // Newest first. Cap this owner before applying the shared limit.
      await io.run(`DELETE FROM artwork WHERE rowid IN (
        SELECT id FROM (SELECT rowid id, SUM(length(body)) OVER (ORDER BY touched DESC,rowid DESC) total
          FROM artwork WHERE owner=?) WHERE total>?)`, owner, USER_BYTES);
      await io.run(`DELETE FROM artwork WHERE rowid IN (
        SELECT id FROM (SELECT rowid id, SUM(length(body)) OVER (ORDER BY touched DESC,rowid DESC) total
          FROM artwork) WHERE total>?)`, TOTAL_BYTES);
    });
  }
  async function close() {
    await Promise.allSettled(pending);
    await (await storage)?.close().catch(() => {});
  }
  return {retain, read, put, close};
}
