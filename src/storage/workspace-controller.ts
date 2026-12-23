import { WorkspaceViews } from '../shell/workspace-views.ts';
import { replacePublishedNapplet, restoreWorkspace, snapshotWorkspace, type Workspace, type WorkspaceSnapshot } from '../shell/workspace.ts';
import { encodeSnapshot, snapshot } from './codec.ts';
import { DiskFullError } from './connection.ts';
import type { WorkspaceRecord, WorkspaceStorage, WorkspaceUpdate } from './database.ts';
import { fail, sanitize, type Binding, type ShellStorageError, type StorageCode } from './ports.ts';

/** Why the newest workspace is only in memory. `restart` means that another save cannot help. */
export type UnsavedReason = 'disk-full' | 'failed' | 'restart';
export interface WorkspaceState {
  readonly workspace: Workspace;
  readonly saving: boolean;
  readonly unsaved: UnsavedReason | null;
  /** The controller has stopped. A failed save alone never sets this. */
  readonly error: StorageCode | null;
}
export interface WorkspaceController {
  readonly views: WorkspaceViews;
  canLoadView(ids: readonly string[]): boolean;
  admitView(id: string): boolean;
  getSnapshot(): WorkspaceState;
  subscribe(listener: () => void): () => void;
  change(workspace: Workspace): void;
  acceptUpdate(update: WorkspaceUpdate): Promise<void>;
  /** Waits for current writes. Check `unsaved` afterwards: the last one may have failed. */
  flush(): Promise<void>;
  /** Tries again to save the newest workspace after a failed save. */
  retry(): void;
  freeze(): void;
  resume(): void;
  revoke(): void;
}

function immutable(workspace: Workspace, previous?: Workspace): Workspace {
  if (typeof workspace.overview !== 'boolean') throw new Error('Invalid overview state');
  const saved = snapshot(snapshotWorkspace(workspace));
  // Deferred native actions capture the current descriptor. Preserve it only when the
  // caller retained the exact immutable object from the previous workspace.
  const existing = new Set(previous?.sessions);
  const sessions = Object.freeze(saved.sessions.map((normalized, index) => {
    const original = workspace.sessions[index]!;
    return existing.has(original) ? original : normalized;
  }));
  // A removed pin must invalidate pending reviews, even if the same revision is pinned again.
  const previousPins = new Set(previous?.pins);
  const pins = Object.freeze(saved.pins!.map((normalized, index) => {
    const original = workspace.pins?.[index];
    return original && previousPins.has(original) ? original : normalized;
  }));
  // Identity-scoped history lives only on this controller. The database format contains no return links.
  const trail = workspace.intentTrail;
  const retain = trail && !workspace.home && !workspace.overview && trail.at(-1) === workspace.focusedId &&
    trail.every(id => sessions.some(session => session.id === id));
  return Object.freeze({ ...restoreWorkspace(saved), sessions, pins, overview: workspace.overview,
    ...(retain ? {intentTrail: Object.freeze([...trail])} : {}) });
}

export async function openWorkspaceController(
  binding: Binding<WorkspaceStorage>, seed: () => Workspace, assertAvailable: (workspace: Workspace) => void,
): Promise<WorkspaceController> {
  let record: WorkspaceRecord;
  let initial: Workspace;
  try {
    const loaded = await binding.port.load();
    initial = immutable(loaded === null ? seed() : restoreWorkspace(loaded.snapshot));
    assertAvailable(initial);
    record = loaded ?? await binding.port.save(snapshotWorkspace(initial), null);
  } catch (error) { binding.revoke(); throw sanitize(error); }
  let state: WorkspaceState = Object.freeze({ workspace: initial, saving: false, unsaved: null, error: null });
  const views = new WorkspaceViews(initial);
  let editable = true;
  let pending: WorkspaceSnapshot | null = null;
  /** The newest snapshot whose save failed. */
  let failed: WorkspaceSnapshot | null = null;
  /** A snapshot that may or may not have been committed. */
  let uncertain: WorkspaceSnapshot | null = null;
  let updating: Promise<void> | null = null;
  let flushing: Promise<void> | null = null;
  const listeners = new Set<() => void>();
  function publish(next: WorkspaceState): void {
    const changed = state.workspace !== next.workspace;
    state = Object.freeze(next);
    if (changed) views.update(next.workspace);
    for (const listener of listeners) listener();
  }
  function stop(code: StorageCode): void {
    pending = null;
    failed = null;
    binding.revoke();
    publish({ ...state, saving: false, error: code });
  }
  /** After a lost acknowledgement, only the database can say which snapshot it holds. */
  async function reconcile(): Promise<void> {
    if (uncertain === null) return;
    const stored = await binding.port.load();
    if (stored?.revision !== record.revision) {
      if (stored?.revision !== record.revision + 1 || encodeSnapshot(stored.snapshot) !== encodeSnapshot(uncertain)) fail('CONFLICT');
      record = stored;
    }
    uncertain = null;
  }
  async function write(next: WorkspaceSnapshot): Promise<void> {
    await reconcile();
    if (encodeSnapshot(next) === encodeSnapshot(record.snapshot)) return;
    try { record = await binding.port.save(next, record.revision); }
    catch (error) {
      if (sanitize(error).code !== 'STORAGE_INDETERMINATE') throw error;
      uncertain = next;
      await reconcile();
      if (encodeSnapshot(next) !== encodeSnapshot(record.snapshot)) throw error;
    }
  }
  function unsavedReason(error: ShellStorageError): UnsavedReason {
    // Another writer, damaged data or a closed connection cannot be fixed by writing again.
    if (error.code === 'CONFLICT' || error.code === 'CORRUPT_STORAGE' || (error.code === 'STORAGE_INDETERMINATE' && uncertain !== null)) return 'restart';
    return error instanceof DiskFullError ? 'disk-full' : 'failed';
  }
  async function drain(): Promise<void> {
    while (pending !== null && state.error === null && state.unsaved !== 'restart') {
      const next = pending;
      pending = null;
      try { await write(next); failed = null; }
      catch (caught) {
        if (state.error !== null) return;
        const error = sanitize(caught);
        if (error.code === 'REVOKED') return stop(error.code);
        const unsaved = unsavedReason(error);
        failed = pending ?? next;
        if (pending === null || unsaved === 'restart') publish({ ...state, saving: false, unsaved });
      }
    }
  }
  function schedule(): void {
    if (flushing !== null || state.error !== null || state.unsaved === 'restart') return;
    flushing = Promise.resolve().then(drain).finally(() => {
      flushing = null;
      if (state.error !== null) return;
      if (pending !== null && state.unsaved !== 'restart') schedule();
      else publish({ ...state, saving: false, unsaved: failed === null ? null : state.unsaved });
    });
  }
  function retry(): void {
    if (failed === null || flushing !== null || state.error !== null || state.unsaved === 'restart') return;
    pending = failed;
    publish({ ...state, saving: true });
    schedule();
  }
  function flush(): Promise<void> { return flushing === null ? Promise.resolve() : flushing.then(flush); }
  async function commitUpdate(update: WorkspaceUpdate): Promise<void> {
    retry();
    await flush();
    const active = () => {
      if (!editable || state.error !== null) fail('REVOKED');
      if (state.unsaved !== null) fail('STORAGE_FAILURE');
      update.assertActive();
    };
    active();
    const next = immutable(replacePublishedNapplet(state.workspace, update.previous.id, update.next));
    assertAvailable(next);
    const saved = await binding.port.save(snapshotWorkspace(next), record.revision, {update: {...update, assertActive: active}});
    record = saved;
    if (!state.error) publish({workspace: next, saving: false, unsaved: null, error: null});
  }
  return Object.freeze({
    views,
    canLoadView: (ids: readonly string[]) => editable && !updating && !state.error && views.canLoadView(ids),
    admitView: (id: string) => editable && !updating && !state.error && views.admitView(id),
    getSnapshot: () => state,
    subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    change: (workspace: Workspace) => {
      if (!editable || updating || state.error !== null) return;
      try {
        const next = immutable(workspace, state.workspace);
        assertAvailable(next);
        pending = snapshotWorkspace(next);
        publish({ ...state, workspace: next, saving: state.unsaved !== 'restart' });
        schedule();
      } catch (error) { stop(sanitize(error).code); }
    },
    acceptUpdate(update: WorkspaceUpdate) {
      if (!editable || updating || state.error) return Promise.reject(new Error('Published update could not be added'));
      updating = commitUpdate(update).finally(() => { updating = null; });
      return updating;
    },
    flush: () => updating ? updating.catch(() => undefined).then(flush) : flush(),
    retry,
    freeze: () => { editable = false; },
    resume: () => { if (state.error === null) editable = true; },
    revoke: () => { if (state.error === null) stop('REVOKED'); },
  });
}
