import {createConnection, type Access} from '../storage/connection.ts';
import {configure} from '../storage/schema.ts';
import {fail, ShellStorageError, type SQLiteModule} from '../storage/ports.ts';
import {hexKey, initialCatalog, NeighborError, type CatalogState, type NeighborOwner} from './catalog-types.ts';

export const NEIGHBOR_DATABASE = 'hypergolic-neighbor-v1.db';
const maxBytes = 1024 * 1024;
const schema = 'CREATE TABLE neighbor_accounts (user TEXT PRIMARY KEY NOT NULL, payload TEXT NOT NULL CHECK(length(CAST(payload AS BLOB)) <= 1048576)) WITHOUT ROWID';
const objects = "CREATE TABLE neighbor_objects (id INTEGER PRIMARY KEY, user TEXT NOT NULL REFERENCES neighbor_accounts(user) ON DELETE CASCADE, channel TEXT NOT NULL, peer TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('event','blob')), digest TEXT NOT NULL, body NOT NULL, size INTEGER NOT NULL CHECK(size BETWEEN 0 AND 10485760), UNIQUE(user,channel,peer,kind,digest))";
const origins = 'CREATE TABLE neighbor_origins (object INTEGER NOT NULL REFERENCES neighbor_objects(id) ON DELETE CASCADE, source TEXT NOT NULL, PRIMARY KEY(object,source)) WITHOUT ROWID';
const erasures = 'CREATE TABLE neighbor_erasures (vault TEXT NOT NULL, user TEXT NOT NULL, PRIMARY KEY(vault,user)) WITHOUT ROWID';
const channelKeys = (s:CatalogState) => [...s.rooms.map(r=>r.channelKey),...(s.nearbyEnabled?[s.nearby.channelKey]:[])];

export async function openCatalogStorage(sqlite:SQLiteModule, platform:'android'|'ios', random:()=>string) {
  const db = await sqlite.openDatabaseAsync(NEIGHBOR_DATABASE,{useNewConnection:true,enableChangeListener:false});
  const connection = createConnection(db);
  try {
    await configure(db,platform);
    await connection.transaction(connection.assertOpen,async io => {
      const rows = await io.all<{sql:string}>("SELECT sql FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%'");
      const [version] = await io.all<{user_version:number}>('PRAGMA user_version');
      if (!rows.length && version?.user_version === 0) {
        await db.execAsync(schema); await db.execAsync(objects); await db.execAsync(origins); await db.execAsync(erasures);
        await db.execAsync('PRAGMA user_version = 3');
      } else if (version?.user_version===1 && rows.length===1 && rows[0].sql===schema) {
        await db.execAsync(objects); await db.execAsync(origins); await db.execAsync(erasures); await db.execAsync('PRAGMA user_version = 3');
      } else if (version?.user_version===2 && rows.length===3 && [schema,objects,origins].every(expected=>rows.some(row=>row.sql===expected))) {
        await db.execAsync(erasures); await db.execAsync('PRAGMA user_version = 3');
      } else if (version?.user_version!==3 || rows.length!==4 || [schema,objects,origins,erasures].some(expected=>!rows.some(row=>row.sql===expected))) {
        fail('CORRUPT_STORAGE');
      }
    });
  } catch (error) {await connection.abort(); throw error;}
  async function access<T>(owner:NeighborOwner, edit:boolean, action:(state:CatalogState,io:Access)=>Promise<T>):Promise<T> {
    const user = hexKey(owner.user), lease = connection.lease(owner.assertActive);
    let domainFailure:NeighborError|undefined;
    try {
      return await lease.submit(undefined, check => connection.transaction(check,async io => {
        const [row] = await io.all<{payload:string}>('SELECT payload FROM neighbor_accounts WHERE user = ?',user);
        const state:CatalogState = row ? JSON.parse(row.payload) : initialCatalog(random);
        hexKey(state.namespace);
        const oldChannels=edit?channelKeys(state):[], oldPeers=edit?state.peers.map(p=>p.peerKey):[];
        let value:T;
        try {value = await action(state,io);}
        catch(error) {
          if(error instanceof NeighborError){domainFailure=error;fail('INVALID_INPUT');}
          throw error;
        }
        if (!row || edit) {
          const payload = JSON.stringify(state);
          if (payload.length > maxBytes){domainFailure=new NeighborError('denied');fail('INVALID_INPUT');}
          if (await io.run('INSERT INTO neighbor_accounts (user,payload) VALUES (?,?) ON CONFLICT(user) DO UPDATE SET payload=excluded.payload',user,payload) !== 1) fail('STORAGE_FAILURE');
        }
        if (edit) {
          const permitted=new Set(channelKeys(state)), peers=new Set(state.peers.map(p=>p.peerKey));
          for(const key of oldChannels) if(!permitted.has(key)) await io.run('DELETE FROM neighbor_objects WHERE user=? AND channel=?',user,key);
          for(const key of oldPeers) if(!peers.has(key)) await io.run('DELETE FROM neighbor_objects WHERE user=? AND peer=?',user,key);
        }
        return value;
      }));
    } catch(error) {
      if(domainFailure && error instanceof ShellStorageError && error.code==='INVALID_INPUT') throw domainFailure;
      throw error;
    } finally {lease.revoke();}
  }
  async function erase(owner:NeighborOwner) {
    const user=hexKey(owner.user), lease=connection.lease(owner.assertActive);
    try {await lease.submit(undefined,check=>connection.transaction(check, async io=>{await io.run('DELETE FROM neighbor_accounts WHERE user = ?',user);}));}
    finally {lease.revoke();}
  }
  const system=connection.lease(connection.assertOpen);
  function markErasure(vault:string,user:string) {
    return system.submit(undefined,check=>connection.transaction(check,async io=>{
      await io.run('INSERT OR IGNORE INTO neighbor_erasures(vault,user) VALUES(?,?)',vault,hexKey(user));
    }));
  }
  function pendingErasures(vault:string) {
    return system.submit(undefined,check=>connection.access(check).all<{user:string}>('SELECT user FROM neighbor_erasures WHERE vault=?',vault));
  }
  function finishErasure(vault:string,user:string) {
    return system.submit(undefined,check=>connection.transaction(check,async io=>{
      await io.run('DELETE FROM neighbor_erasures WHERE vault=? AND user=?',vault,hexKey(user));
    }));
  }
  return {access, erase, markErasure, pendingErasures, finishErasure, close:connection.close};
}
export type CatalogStorage = Awaited<ReturnType<typeof openCatalogStorage>>;
