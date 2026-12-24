import type { NappletDescriptor, Workspace } from './workspace.ts';
import { MAX_LOADED_VIEWS } from './workspace-activity.ts';

/** What a background view would lose: nothing is running, its guest says all is saved, or its guest cannot say. */
export type IdleWork = 'empty' | 'clean' | 'unknown';
type Suspension = {
  canSuspend(session: NappletDescriptor): boolean;
  trySuspend(session: NappletDescriptor): boolean;
  /** Null keeps the view: it has unsaved work, the app still owes it work, or it has not answered. */
  idle?(session: NappletDescriptor): IdleWork | null;
  release?(session: NappletDescriptor): boolean;
};
type Released = IdleWork | 'checkpoint';
export type ReloadedCard = Readonly<{sessionId: string; mayHaveLostWork: boolean}>;

/** Per-workspace resident views, ordered from least to most recently focused.
 * Workspace cards and their durable identities have a separate lifetime. */
export class WorkspaceViews {
  private workspace: Workspace;
  private loaded: ReadonlySet<string> = new Set();
  private guard: Suspension | null = null;
  /** Why each unloaded card lost its view. A card that was never loaded has no entry. */
  private readonly released = new Map<string, Released>();
  private reloaded: ReloadedCard | null = null;
  private readonly listeners = new Set<() => void>();

  constructor(initial: Workspace) {
    this.workspace = initial;
    this.update(initial);
  }

  getSnapshot = () => this.loaded;
  getReloaded = () => this.reloaded;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  bind(guard: Suspension) {
    this.guard = guard;
    return () => { if (this.guard === guard) this.guard = null; };
  }

  private publish(ids: ReadonlySet<string>) {
    this.loaded = ids;
    for (const listener of this.listeners) listener();
  }

  private candidates(ids: ReadonlySet<string>) {
    const byId = new Map(this.workspace.sessions.map(session => [session.id, session]));
    return Array.from(ids, id => byId.get(id)).filter((session): session is NappletDescriptor =>
      session !== undefined && session.id !== this.workspace.focusedId);
  }

  canLoadView(ids: readonly string[]): boolean {
    return this.loaded.size < MAX_LOADED_VIEWS || ids.some(id => this.loaded.has(id)) ||
      this.candidates(this.loaded).some(session => this.guard?.canSuspend(session) || this.guard?.idle?.(session));
  }

  private drop(ids: Set<string>, session: NappletDescriptor, reason: Released) {
    ids.delete(session.id);
    this.released.set(session.id, reason);
  }

  /** Unload the least recently focused view whose guest is in this state. */
  private releaseOne(ids: Set<string>, work: IdleWork): boolean {
    const victim = this.candidates(ids).find(session => this.guard?.idle?.(session) === work && this.guard.release?.(session));
    if (victim) this.drop(ids, victim, work);
    return victim !== undefined;
  }

  private suspendOne(ids: Set<string>): boolean {
    const victim = this.candidates(ids).find(session => this.guard?.trySuspend(session));
    if (victim) this.drop(ids, victim, 'checkpoint');
    return victim !== undefined;
  }

  /** Lose as little as possible: a guest that cannot say whether its work is saved goes last. */
  private makeRoom(ids: Set<string>): boolean {
    return ids.size < MAX_LOADED_VIEWS || this.releaseOne(ids, 'empty') || this.suspendOne(ids) ||
      this.releaseOne(ids, 'clean') || this.releaseOne(ids, 'unknown');
  }

  /** Called synchronously at the link broker's commit, while its source is still protected. */
  admitView(id: string): boolean {
    if (this.loaded.has(id) || this.loaded.size < MAX_LOADED_VIEWS) return true;
    const next = new Set(this.loaded);
    if (!this.makeRoom(next)) return false;
    this.publish(next);
    return true;
  }

  update(workspace: Workspace) {
    const present = new Set(workspace.sessions.map(session => session.id));
    const next = new Set([...this.loaded].filter(id => present.has(id)));
    const focus = workspace.overview ? null : workspace.focusedId;
    if (focus && present.has(focus) && (next.delete(focus) || this.makeRoom(next))) next.add(focus);
    this.workspace = workspace;
    for (const id of this.released.keys()) if (!present.has(id)) this.released.delete(id);
    const notice = this.reloaded;
    if (notice && notice.sessionId !== workspace.focusedId) this.reloaded = null;
    if (focus && next.has(focus)) this.noteReload(focus);
    const previous = [...this.loaded];
    const moved = next.size !== previous.length || [...next].some((id, index) => id !== previous[index]);
    if (moved || notice !== this.reloaded) this.publish(moved ? next : this.loaded);
  }

  /** A restored checkpoint reports its own progress, and an empty card had nothing to lose. */
  private noteReload(id: string) {
    const reason = this.released.get(id);
    this.released.delete(id);
    if (reason === 'clean' || reason === 'unknown') {
      this.reloaded = Object.freeze({sessionId: id, mayHaveLostWork: reason === 'unknown'});
    }
  }

  dismissReloaded = () => {
    if (!this.reloaded) return;
    this.reloaded = null;
    this.publish(this.loaded);
  };

  /** A background answer arrived. The focused card may have been waiting for room. */
  retry() { this.update(this.workspace); }

  /** Release every view that says it is saved. Risk unknown work, one view at a time, only when none did. */
  trimBackground() {
    const next = new Set(this.loaded);
    for (const session of this.candidates(next)) {
      const work = this.guard?.idle?.(session);
      if (this.guard?.trySuspend(session)) this.drop(next, session, 'checkpoint');
      else if (work && work !== 'unknown' && this.guard?.release?.(session)) this.drop(next, session, work);
    }
    if (next.size === this.loaded.size) this.releaseOne(next, 'unknown');
    if (next.size !== this.loaded.size) this.publish(next);
  }
}
