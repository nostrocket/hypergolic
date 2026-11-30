import {createConnection} from '../storage/connection.ts';
import {configure} from '../storage/schema.ts';
import {fail, type SQLiteModule} from '../storage/ports.ts';
import {hexKey, initialCatalog, NeighborError, type CatalogState, type NeighborOwner} from './catalog-types.ts';

export const NEIGHBOR_DATABASE = 'hypergolic-neighbor-v1.db';
const maxBytes = 1024 * 1024;
const schema = 'CREATE TABLE neighbor_accounts (user TEXT PRIMARY KEY NOT NULL, payload TEXT NOT NULL CHECK(length(CAST(payload AS BLOB)) <= 1048576)) WITHOUT ROWID';
type Outcome<T> = {value:T} | {error:NeighborError};

export async function openCatalogStorage(sqlite:SQLiteModule, platform:'android'|'ios', random:()=>string) {
  const db = await sqlite.openDatabaseAsync(NEIGHBOR_DATABASE,{useNewConnection:true,enableChangeListener:false});
  const connection = createConnection(db);
  try {
    await configure(db,platform);
    await connection.transaction(connection.assertOpen,async io => {
      const rows = await io.all<{sql:string}>("SELECT sql FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%'");
      const [version] = await io.all<{user_version:number}>('PRAGMA user_version');
      if (!rows.length && version?.user_version === 0) {
        await db.execAsync(schema); await db.execAsync('PRAGMA user_version = 1');
      } else if (version?.user_version !== 1 || rows.length !== 1 || rows[0].sql !== schema) fail('CORRUPT_STORAGE');
    });
  } catch (error) {await connection.abort(); throw error;}
  async function access<T>(owner:NeighborOwner, edit:boolean, action:(state:CatalogState)=>Promise<T>):Promise<T> {
    const user = hexKey(owner.user), lease = connection.lease(owner.assertActive);
    try {
      const outcome:Outcome<T> = await lease.submit(undefined, check => connection.transaction(check,async io => {
        const [row] = await io.all<{payload:string}>('SELECT payload FROM neighbor_accounts WHERE user = ?',user);
        const state:CatalogState = row ? JSON.parse(row.payload) : initialCatalog(random);
        const namespace = state.namespace;
        hexKey(namespace);
        let value:T;
        try {value = await action(state);}
        catch(error) {if (error instanceof NeighborError) return {error}; throw error;}
        if (!row || edit) {
          const payload = JSON.stringify(state);
          if (payload.length > maxBytes) return {error:new NeighborError('denied')};
          if (await io.run('INSERT INTO neighbor_accounts (user,payload) VALUES (?,?) ON CONFLICT(user) DO UPDATE SET payload=excluded.payload',user,payload) !== 1) fail('STORAGE_FAILURE');
        }
        return {value};
      }));
      if ('error' in outcome) throw outcome.error;
      return outcome.value;
    } finally {lease.revoke();}
  }
  async function erase(owner:NeighborOwner) {
    const user=hexKey(owner.user), lease=connection.lease(owner.assertActive);
    try {await lease.submit(undefined,check=>connection.transaction(check, async io=>{await io.run('DELETE FROM neighbor_accounts WHERE user = ?',user);}));}
    finally {lease.revoke();}
  }
  return {access,erase,close:connection.close};
}
export type CatalogStorage = Awaited<ReturnType<typeof openCatalogStorage>>;
