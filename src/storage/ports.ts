export type { SQLiteConnection, SQLiteModule, SQLiteValue } from './sqlite.ts';
export type StorageCode = 'INVALID_INPUT' | 'CORRUPT_STORAGE' | 'STORAGE_FAILURE' | 'STORAGE_INDETERMINATE'
  | 'REVOKED' | 'CANCELLED' | 'BUSY' | 'QUOTA_EXCEEDED' | 'CONFLICT' | 'TARGET_RETAINED' | 'SELECTION_MISMATCH';
export class ShellStorageError extends Error {
  readonly code: StorageCode;
  readonly diskFull: boolean;
  constructor(code: StorageCode, diskFull = false) { super(code); this.name = 'ShellStorageError'; this.code = code; this.diskFull = diskFull; }
}
/** SQLite's own text for SQLITE_FULL. Expo SQLite passes it through on both platforms. */
function isDiskFull(error: unknown): boolean {
  return error instanceof ShellStorageError ? error.diskFull : error instanceof Error && error.message.includes('database or disk is full');
}
export function fail(code: StorageCode): never { throw new ShellStorageError(code); }
export function sanitize(error: unknown): ShellStorageError {
  return error instanceof ShellStorageError ? error : new ShellStorageError('STORAGE_FAILURE', isDiskFull(error));
}
/** The write may have reached the database. Read it back before writing again. */
export function indeterminate(error: unknown): ShellStorageError {
  return new ShellStorageError('STORAGE_INDETERMINATE', isDiskFull(error));
}
export const LIMITS = Object.freeze({ namespaceBytes: 1024 * 1024, keys: 256, keyBytes: 1024,
  valueBytes: 512 * 1024, bindingRequests: 16, totalRequests: 128, workspaceBytes: 512 * 1024 });
export type Scope = 'shared' | 'instance';
export interface RequestOptions { readonly signal?: AbortSignal }
/** Native registry checks generation, identity epoch, expiry, current source and capability here. */
export interface TrustedUser { readonly user: string; readonly assertActive: () => void }
export interface TrustedApp extends TrustedUser { readonly publisher: string; readonly appId: string }
export interface TrustedRegistration extends TrustedApp { readonly version: string; readonly instanceId: string }
/** Exact NAP capability-domain identifiers granted for one identity, publisher and app. */
export interface AccessGrant { readonly revision: number; readonly domains: readonly string[]; readonly supportReview?: string }
export interface StringStorage {
  get(key: string, scope?: Scope, options?: RequestOptions): Promise<string | null>;
  set(key: string, value: string, scope?: Scope, options?: RequestOptions): Promise<void>;
  remove(key: string, scope?: Scope, options?: RequestOptions): Promise<void>;
  keys(scope?: Scope, options?: RequestOptions): Promise<readonly string[]>;
}
export interface Binding<T> { readonly port: T; revoke(): void }
