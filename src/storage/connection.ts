import { fail, LIMITS, sanitize, ShellStorageError, type RequestOptions, type SQLiteConnection, type SQLiteValue } from './ports.ts';
export type Params = SQLiteValue[];
export type Check = () => void;
export interface Access {
  all<T>(sql: string, ...params: Params): Promise<T[]>;
  run(sql: string, ...params: Params): Promise<number>;
}
/** The device has no room for this write. The code still says what is known about the outcome. */
export class DiskFullError extends ShellStorageError {}
/** SQLite's own text for SQLITE_FULL. Expo SQLite passes it through on both platforms. */
const diskFull = (error: unknown) => error instanceof DiskFullError || (error instanceof Error && error.message.includes('database or disk is full'));
const writeFailure = (error: unknown) => diskFull(error) && !(error instanceof ShellStorageError) ? new DiskFullError('STORAGE_FAILURE') : sanitize(error);
const indeterminate = (error: unknown) => new (diskFull(error) ? DiskFullError : ShellStorageError)('STORAGE_INDETERMINATE');
const safeCount = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
export function createConnection(db: SQLiteConnection) {
  let closed = false, poisoned = false, pending = 0;
  const committedChecks = new WeakSet<Check>();
  let tail: Promise<unknown> = Promise.resolve();
  async function poison(): Promise<void> { poisoned = true; closed = true; try { await db.closeAsync(); } catch { /* Never reuse a poisoned connection. */ } }
  function access(check: Check): Access {
    return {
      all: async <T>(sql: string, ...params: Params) => { check(); const rows = await db.getAllAsync<T>(sql, ...params); check(); return rows; },
      run: async (sql: string, ...params: Params) => { check(); const result = await db.runAsync(sql, ...params); check(); if (!safeCount(result.changes)) fail('CORRUPT_STORAGE'); return result.changes; },
    };
  }
  async function transaction<T>(check: Check, action: (io: Access) => Promise<T>): Promise<T> {
    let attemptedCommit = false, committed = false;
    try {
      check(); await db.execAsync('BEGIN IMMEDIATE'); check();
      const result = await action(access(check));
      check(); attemptedCommit = true; await db.execAsync('COMMIT'); committed = true; committedChecks.add(check); check();
      return result;
    } catch (error) {
      if (committed) return fail('STORAGE_INDETERMINATE');
      let active: boolean;
      try { active = await db.isInTransactionAsync(); if (active) await db.execAsync('ROLLBACK'); }
      catch { await poison(); throw indeterminate(error); }
      if (attemptedCommit && !committed && !active) throw indeterminate(error);
      throw writeFailure(error);
    }
  }
  function queue<T>(check: Check, action: () => Promise<T>): Promise<T> {
    try { check(); } catch (error) { return Promise.reject(sanitize(error)); }
    if (pending >= LIMITS.totalRequests) return Promise.reject(new ShellStorageError('BUSY'));
    pending++;
    const result = tail.then(async () => {
      check();
      try {
        const value = await action();
        try { check(); }
        catch (error) { if (committedChecks.has(check)) return fail('STORAGE_INDETERMINATE'); throw error; }
        return value;
      } catch (error) { throw sanitize(error); }
    });
    tail = result.catch(() => undefined);
    return result.finally(() => { pending--; });
  }
  function lease(assertActive: Check) {
    let revoked = false, requests = 0;
    function check(signal?: AbortSignal): void {
      if (poisoned) fail('STORAGE_INDETERMINATE');
      if (closed || revoked) fail('REVOKED');
      if (signal?.aborted) fail('CANCELLED');
      try { assertActive(); } catch { fail('REVOKED'); }
    }
    return {
      revoke: () => { revoked = true; },
      submit: <T>(options: RequestOptions | undefined, action: (check: Check) => Promise<T>): Promise<T> => {
        const signal = options?.signal;
        const validate = () => check(signal);
        try {
          validate();
          if (requests >= LIMITS.bindingRequests) return Promise.reject(new ShellStorageError('BUSY'));
          requests++;
          const result = queue(validate, () => action(validate));
          return result.finally(() => { requests--; });
        } catch (error) { return Promise.reject(sanitize(error)); }
      },
    };
  }
  function close(): Promise<void> {
    if (closed) return Promise.reject(new ShellStorageError('REVOKED'));
    closed = true;
    const result = tail.then(async () => { try { await db.closeAsync(); } catch { fail('STORAGE_FAILURE'); } });
    tail = result.catch(() => undefined);
    return result;
  }
  return { access, transaction, lease, close, assertOpen: () => { if (closed) fail('REVOKED'); },
    abort: async () => { if (!closed) await poison(); } };
}
export type StorageConnection = ReturnType<typeof createConnection>;
