import {updateSchema} from './update-catalog.ts';
import {createConnection, type Access} from '../storage/connection.ts';
import {configure} from '../storage/schema.ts';
import {fail, ShellStorageError, type SQLiteModule} from '../storage/ports.ts';
import {hexKey, initialCatalog, NeighborError, type CatalogState, type StoredCatalog, type NeighborOwner} from './catalog-types.ts';

export const NEIGHBOR_DATABASE = 'hypergolic-neighbor-v1.db';
const maxBytes = 1024 * 1024;
const schema = 'CREATE TABLE neighbor_accounts (user TEXT PRIMARY KEY NOT NULL, payload TEXT NOT NULL CHECK(length(CAST(payload AS BLOB)) <= 1048576)) WITHOUT ROWID';
const objects = "CREATE TABLE neighbor_objects (id INTEGER PRIMARY KEY, user TEXT NOT NULL REFERENCES neighbor_accounts(user) ON DELETE CASCADE, channel TEXT NOT NULL, peer TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('event','blob')), digest TEXT NOT NULL, body NOT NULL, size INTEGER NOT NULL CHECK(size BETWEEN 0 AND 10485760), UNIQUE(user,channel,peer,kind,digest))";
const origins = 'CREATE TABLE neighbor_origins (object INTEGER NOT NULL REFERENCES neighbor_objects(id) ON DELETE CASCADE, source TEXT NOT NULL, PRIMARY KEY(object,source)) WITHOUT ROWID';
const erasures = 'CREATE TABLE neighbor_erasures (vault TEXT NOT NULL, user TEXT NOT NULL, PRIMARY KEY(vault,user)) WITHOUT ROWID';
const channelKeys = (s:CatalogState) => [...s.rooms.map(r=>r.channelKey),...(s.nearbyEnabled?[s.nearby.channelKey]:[])];

export async function openCatalogStorage(sqlite:SQLiteModule, platform:'android'|'ios', random:()=>string, proximityAvailable=true) {
  const db = await sqlite.openDatabaseAsync(NEIGHBOR_DATABASE,{useNewConnection:true,enableChangeListener:false});
  const connection = createConnection(db);
  try {
    await configure(db,platform);
    await connection.transaction(connection.assertOpen,async io => {
      const [rows,[version]]=await Promise.all([
        io.all<{sql:string}>("SELECT sql FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%'"),io.all<{user_version:number}>('PRAGMA user_version'),
      ]);
      const revisions=[[],[schema],[schema,objects,origins],[schema,objects,origins,erasures],[schema,objects,origins,erasures,updateSchema]];
      const installed=revisions[version?.user_version??-1];
      if(!installed || rows.length!==installed.length || installed.some(def=>!rows.some(row=>row.sql===def)))fail('CORRUPT_STORAGE');
      if(version?.user_version!==4){
        const ddl=[...revisions[4]!.slice(installed.length),'PRAGMA user_version = 4'];
        await db.execAsync(ddl.join('; '));
      }
    });
  } catch (error) {await connection.abort(); throw error;}
  async function access<T>(owner:NeighborOwner, edit:boolean, action:(state:CatalogState,io:Access)=>Promise<T>):Promise<T> {
    const user = hexKey(owner.user), lease = connection.lease(owner.assertActive);
    let domainFailure:NeighborError|undefined;
    try {
      return await lease.submit(undefined, check => connection.transaction(check,async io => {
        const [row] = await io.all<{payload:string}>('SELECT payload FROM neighbor_accounts WHERE user = ?',user);
        const stored:StoredCatalog = row ? JSON.parse(row.payload) : initialCatalog(random);
        const state:CatalogState = {...stored,proximityAvailable};
        hexKey(state.namespace);
        const oldChannels=edit?channelKeys(state):[], oldPeers=edit?state.peers.map(p=>p.peerKey):[];
        let value:T;
        try {value = await action(state,io);}
        catch(error) {
          if(error instanceof NeighborError){domainFailure=error;fail('INVALID_INPUT');}
          throw error;
        }
        if (!row || edit) {
          // Persist the user's choice across OS upgrades and hardware changes.
          const {proximityAvailable: _deviceCapability, ...account} = state;
          const payload = JSON.stringify(account);
          if (payload.length > maxBytes){domainFailure=new NeighborError('denied');fail('INVALID_INPUT');}
          if (await io.run('INSERT INTO neighbor_accounts (user,payload) VALUES (?,?) ON CONFLICT(user) DO UPDATE SET payload=excluded.payload',user,payload) !== 1) fail('STORAGE_FAILURE');
        }
        if (edit) {
          const permitted=new Set(channelKeys(state)), peers=new Set(state.peers.map(p=>p.peerKey));
          const removed=oldChannels.filter(key=>!permitted.has(key)), forgotten=oldPeers.filter(key=>!peers.has(key));
          if(removed.length){
            const condition=' WHERE user=? AND channel IN ('+removed.map(()=>'?').join(',')+')';
            await io.run('DELETE FROM neighbor_objects'+condition,user,...removed);
            await io.run('DELETE FROM neighbor_updates'+condition,user,...removed);
          }
          if(forgotten.length)await io.run('DELETE FROM neighbor_objects WHERE user=? AND peer IN ('+forgotten.map(()=>'?').join(',')+')',user,...forgotten);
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
  return {proximityAvailable, access, erase, markErasure, pendingErasures, finishErasure, close:connection.close};
}
export type CatalogStorage = Awaited<ReturnType<typeof openCatalogStorage>>;
