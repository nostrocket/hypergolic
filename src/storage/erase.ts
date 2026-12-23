import {publicKey} from './codec.ts';
import type {StorageConnection} from './connection.ts';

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
