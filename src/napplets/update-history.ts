import type {NappletDescriptor} from '../shell/workspace.ts';
import type {SQLiteModule, TrustedUser} from '../storage/ports.ts';
import {rowsBetweenUses} from '../storage/erase.ts';
import {isPublishedEventId} from './published-identity.ts';

export const DAY = 24 * 60 * 60 * 1000;
export type HistoryEntry = Readonly<{
  key: string; checkedAt?: number; eventId?: string; createdAt?: number;
  failures?: number; retryAt?: number;
}>;
export type UpdateHistory = {manualOnly:boolean; records: readonly HistoryEntry[]};
export const installedKey = (pin: NappletDescriptor) => JSON.stringify([pin.publisher,pin.appId,pin.eventId,pin.version]);

const DATABASE = 'hypergolic-pin-updates-v1.db';
const table = `CREATE TABLE IF NOT EXISTS pin_updates (
  owner TEXT PRIMARY KEY, manual INTEGER NOT NULL CHECK(manual IN (0,1)),
  records TEXT NOT NULL CHECK(length(records)<=131072))`;

export const updateHistoryRows = (sqlite: SQLiteModule) => rowsBetweenUses(sqlite, DATABASE, 'pin_updates', 'owner');

function valid(entry: HistoryEntry, now: number) {
  return entry && typeof entry.key === 'string' && entry.key.length <= 2048 &&
    (entry.checkedAt === undefined || Number.isSafeInteger(entry.checkedAt) && entry.checkedAt > 0 && entry.checkedAt <= now) &&
    (entry.eventId === undefined || isPublishedEventId(entry.eventId) && !!entry.checkedAt &&
      Number.isSafeInteger(entry.createdAt) && entry.createdAt! >= 0) &&
    (entry.failures === undefined || Number.isSafeInteger(entry.failures) && entry.failures > 0 && entry.failures <= 8 &&
      Number.isSafeInteger(entry.retryAt) && entry.retryAt! <= now + DAY);
}

/** Advisory IDs cannot grant access or supply an install. Persist no event content, artwork or HTML. */
export function createUpdateHistory(sqlite: SQLiteModule) {
  let tail: Promise<unknown> = Promise.resolve();
  function access(owner: TrustedUser, now:number, write?:UpdateHistory) {
    const job = tail.then(async () => {
      owner.assertActive();
      const db = await sqlite.openDatabaseAsync(DATABASE,{useNewConnection:true, enableChangeListener:false});
      try {
        await db.execAsync('PRAGMA trusted_schema = OFF');
        await db.execAsync(table);
        owner.assertActive();
        if (write) {
          const result = await db.runAsync('INSERT OR REPLACE INTO pin_updates(owner,manual,records) VALUES(?,?,?)',
            owner.user, Number(write.manualOnly), JSON.stringify(write.records));
          if (result.changes !== 1) throw new Error('Update history unavailable');
          return write;
        }
        const [row] = await db.getAllAsync<{manual:number; records:string}>('SELECT manual, records FROM pin_updates WHERE owner=?', owner.user);
        owner.assertActive();
        if (!row) return {manualOnly:false,records:[]};
        if (![0,1].includes(row.manual) || typeof row.records !== 'string' || row.records.length > 131072) {
          throw new Error('Invalid update settings');
        }
        const entries: HistoryEntry[] = JSON.parse(row.records);
        if (!Array.isArray(entries) || entries.length > 64) throw new Error('Invalid update history');
        return {manualOnly:row.manual === 1,records:entries.filter(entry => valid(entry, now))};
      } finally { await db.closeAsync(); }
    });
    tail = job.catch(() => {});
    return job;
  }
  return {
    read: (owner:TrustedUser, now:number) => access(owner,now),
    write: (owner:TrustedUser, data:UpdateHistory) => access(owner,0,data),
  };
}
