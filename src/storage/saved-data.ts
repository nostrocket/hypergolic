import {publicKey, text, version} from './codec.ts';
import type {Access, StorageConnection} from './connection.ts';
import {eraseUserRows, inTurn} from './erase.ts';
import {fail, type Binding, type TrustedUser} from './ports.ts';
import {APP_OWNER_PREDICATE as OWNER} from './schema.ts';
import {safeCount, VERSION, type AppOwner} from './version-data.ts';

export type SavedApp = Readonly<{publisher: string; appId: string}>;
export type SavedVersion = SavedApp & Readonly<{version: string}>;
/** Shell-only view of what napplets saved for one identity. It returns sizes and versions, never contents. */
export interface SavedDataControl {
  apps(): Promise<readonly (SavedApp & Readonly<{bytes: number}>)[]>;
  /** Every version that was opened or updated. Each may also have a settings record. */
  versions(app?: SavedApp): Promise<readonly SavedVersion[]>;
  /** Drops the record of versions whose settings are gone, unless they still hold data. */
  forget(versions: readonly SavedVersion[]): Promise<void>;
  /** Permanently deletes one napplet's saved strings and documents, in every version. */
  remove(app: SavedApp): Promise<void>;
}

const APPS = `SELECT publisher, app, sum(size) AS bytes FROM (
  SELECT publisher, app, 0 AS size FROM app_versions WHERE user = ?1
  UNION ALL SELECT publisher, app, length(CAST(key AS BLOB)) + length(CAST(value AS BLOB)) FROM saved_strings WHERE user = ?1
  UNION ALL SELECT publisher, app, length(bytes) FROM documents WHERE user = ?1
  UNION ALL SELECT publisher, app, 0 FROM document_directories WHERE user = ?1
) GROUP BY publisher, app ORDER BY bytes DESC, publisher, app`;
const UNUSED = `DELETE FROM app_versions WHERE ${VERSION}
  AND NOT EXISTS (SELECT 1 FROM saved_strings AS held WHERE held.user = app_versions.user AND held.publisher = app_versions.publisher
    AND held.app = app_versions.app AND held.version = app_versions.version)
  AND NOT EXISTS (SELECT 1 FROM selected_versions AS used WHERE used.user = app_versions.user AND used.publisher = app_versions.publisher
    AND used.app = app_versions.app AND used.version = app_versions.version)
  AND NOT EXISTS (SELECT 1 FROM update_receipts AS receipt WHERE receipt.user = app_versions.user AND receipt.publisher = app_versions.publisher
    AND receipt.app = app_versions.app AND app_versions.version IN (receipt.version, receipt.previous_version))`;
const APP_TABLES = ['saved_strings', 'update_receipts', 'selected_versions', 'app_versions', 'documents', 'document_directories'];

const appOf = (row: {publisher: string; app: string}): SavedApp => {
  try { return {publisher: publicKey(row.publisher), appId: text(row.app, 1024)}; } catch { return fail('CORRUPT_STORAGE'); }
};

/** An update keeps the installed version and the one it replaced. Anything older is deleted with it. */
export async function dropOlderData(io: Access, owner: AppOwner | readonly string[], from: string, target: string): Promise<void> {
  await io.run(`DELETE FROM saved_strings WHERE ${OWNER} AND version NOT IN (?, ?)`, ...owner, from, target);
  await io.run(`DELETE FROM update_receipts WHERE ${OWNER} AND (version NOT IN (?, ?) OR previous_version NOT IN (?, ?))`, ...owner, from, target, from, target);
}

export function bindSavedData(connection: StorageConnection, owner: TrustedUser): Binding<SavedDataControl> {
  const {lease, access, transaction} = connection;
  const user = publicKey(owner.user), binding = lease(owner.assertActive);
  const scope = (app: SavedApp): AppOwner => [user, publicKey(app.publisher), text(app.appId, 1024)];
  return Object.freeze({revoke: binding.revoke, port: Object.freeze({
    apps: () => binding.submit(undefined, async check => {
      const rows = await access(check).all<{publisher: string; app: string; bytes: number}>(APPS, user);
      return rows.map(row => ({...appOf(row), bytes: safeCount(row.bytes) ? row.bytes : fail('CORRUPT_STORAGE')}));
    }),
    versions: (app?: SavedApp) => {
      const params = app ? scope(app) : [user];
      return binding.submit(undefined, async check => {
        const rows = await access(check).all<{publisher: string; app: string; version: string}>(
          `SELECT publisher, app, version FROM app_versions WHERE ${app ? OWNER : 'user = ?'}`, ...params);
        return rows.map(row => {
          try { return {...appOf(row), version: version(row.version)}; } catch { return fail('CORRUPT_STORAGE'); }
        });
      });
    },
    forget: (versions: readonly SavedVersion[]) => {
      const params = versions.map(item => [...scope(item), version(item.version)]);
      return binding.submit(undefined, check => transaction(check, io => inTurn(params, async row => { await io.run(UNUSED, ...row); })));
    },
    remove: (app: SavedApp) => {
      const params = scope(app);
      return binding.submit(undefined, check => transaction(check, io => inTurn(APP_TABLES, async table => {
        await io.run(`DELETE FROM ${table} WHERE ${OWNER}`, ...params);
      })));
    },
  })});
}

export const eraseShellRows = (connection: StorageConnection, user: string) =>
  eraseUserRows(connection, user, [...APP_TABLES, 'access_grants', 'workspaces']);
