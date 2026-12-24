import {publicKey} from './codec.ts';
import {createConnection, type StorageConnection} from './connection.ts';
import type {SQLiteModule} from './sqlite.ts';

/** Runs one step after another, and stops at the first failure. */
export const inTurn = <T>(items: readonly T[], action: (item: T) => Promise<void>): Promise<void> =>
  items.reduce((previous, item) => previous.then(() => action(item)), Promise.resolve());

/** Stores that hold rows for an identity implement this, so deleting the identity can clear them. */
export interface IdentityRows { eraseUser(user: string): Promise<void> }

/** Deletes every row an identity owns in one transaction. List referencing tables before the tables they reference. */
export async function eraseUserRows(connection: StorageConnection, user: string, tables: readonly string[]): Promise<void> {
  const key = publicKey(user), lease = connection.lease(connection.assertOpen);
  try {
    await lease.submit(undefined, check => connection.transaction(check, io => inTurn(tables, async table => {
      await io.run(`DELETE FROM ${table} WHERE user = ?`, key);
    })));
  } finally { lease.revoke(); }
}

/** Rows in a database that is opened only while it is used. Nothing is created when it was never used. */
export function rowsBetweenUses(sqlite: SQLiteModule, database: string, table: string, column: 'user' | 'owner'): IdentityRows {
  return {async eraseUser(user) {
    const key = publicKey(user), connection = createConnection(
      await sqlite.openDatabaseAsync(database, {useNewConnection: true, enableChangeListener: false}));
    const lease = connection.lease(connection.assertOpen);
    try {
      await lease.submit(undefined, check => connection.transaction(check, async io => {
        const found = await io.all("SELECT name FROM sqlite_schema WHERE type = 'table' AND name = ?", table);
        if (found.length) await io.run(`DELETE FROM ${table} WHERE ${column} = ?`, key);
      }));
    } finally { lease.revoke(); await connection.close(); }
  }};
}
