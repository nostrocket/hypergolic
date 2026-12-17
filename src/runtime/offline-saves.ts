import type {ShellDatabase} from '../storage/database.ts';

export type OfflineSave = Readonly<{id:string; state:'waiting'|'downloading'; index:number; total:number; progress:number}>;
export type OfflineSavePort = Readonly<{
  setOfflineSaveControlAvailable(available: boolean): void;
  setOfflineSaveGrantChanging(user: string, publisher: string, appId: string, applying: boolean): void;
  offlineSaveStatus(): unknown;
  cancelOfflineSave(id: string): void | Promise<void>;
}>;

const jobId = /^[!-~]{1,128}$/;
function validCount(value: unknown, max: number): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= max;
}
export function readOfflineSave(value: unknown): OfflineSave | null {
  if (!value || typeof value !== 'object') return null;
  const {id, state, index, total, progress} = value as Record<string,unknown>;
  if (typeof id !== 'string' || !jobId.test(id) || (state !== 'waiting' && state !== 'downloading') ||
      !validCount(total, 4) || !validCount(index, total - 1) || !validCount(progress, 100)) return null;
  return {id,state,index,total,progress};
}

/** Independent saves require both a trusted cancel surface and a native fence before grant changes. */
export function bindOfflineSaves(database: Pick<ShellDatabase, 'observeAppAuthority'>, native: OfflineSavePort) {
  if (!database.observeAppAuthority || !native.setOfflineSaveControlAvailable || !native.setOfflineSaveGrantChanging ||
      !native.offlineSaveStatus || !native.cancelOfflineSave) return null;
  const release = database.observeAppAuthority(({user,publisher,appId}, applying) =>
    native.setOfflineSaveGrantChanging(user, publisher, appId, applying));
  let active = true;
  try { native.setOfflineSaveControlAvailable(true); }
  catch { release(); return null; }
  return Object.freeze({
    async status() {
      if (!active) return null;
      const value = await native.offlineSaveStatus();
      return active ? readOfflineSave(value) : null;
    },
    async cancel(id: string) {
      if (active && jobId.test(id)) await native.cancelOfflineSave(id);
    },
    close() {
      if (!active) return;
      active = false;
      release();
      native.setOfflineSaveControlAvailable(false);
    },
  });
}

export type OfflineSaves = NonNullable<ReturnType<typeof bindOfflineSaves>>;

/** Starting a save requires approval in a focused napplet. Check on Home entry
 * and foreground return, then track only an existing native job. */
export function watchOfflineSave(service: Pick<OfflineSaves, 'status'>, publish: (job: OfflineSave | null) => void) {
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let retryDelay = 1000;
  async function read() {
    let job: OfflineSave | null;
    try {
      job = await service.status();
      retryDelay = 1000;
    } catch {
      if (stopped) return;
      // A failed read does not confirm completion. Keep the cancel control
      // usable while the native status is unknown.
      timer = setTimeout(read, retryDelay);
      retryDelay = Math.min(30_000, retryDelay * 2);
      return;
    }
    if (stopped) return;
    publish(job);
    if (job) timer = setTimeout(read, 1000);
  }
  void read();
  return () => { stopped = true; clearTimeout(timer); };
}
