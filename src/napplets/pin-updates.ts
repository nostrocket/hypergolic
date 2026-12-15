import type {NappletDescriptor} from '../shell/workspace.ts';
import {checkBatch, eligiblePins, retryUpdate, type UpdatePorts} from './update-check.ts';
import {UPDATE_BATCH_SIZE} from './published-relay-request.ts';
import {createUpdateHistory, DAY, installedKey, type HistoryEntry} from './update-history.ts';

type Entry = Readonly<{pin:NappletDescriptor; checkedAt?:number; failed?:boolean; eventId?:string}>;
export type PinUpdatesSnapshot = Readonly<{
  entries: readonly Entry[]; busy:boolean; manualOnly:boolean; error?:string;
}>;
export const NO_UPDATES: PinUpdatesSnapshot = {entries:[], busy:false, manualOnly:true};

function due(record: HistoryEntry | undefined, now:number) {
  if (record?.failures) return record.retryAt!;
  return record?.checkedAt && record.checkedAt <= now ? record.checkedAt + DAY : 0;
}

type History = ReturnType<typeof createUpdateHistory>;
type Account = ReturnType<UpdatePorts['identity']['sessionAuthority']>;

/** A single active identity owns the timer, any in-flight batch and its visible records. */
class UpdateSession {
  private readonly account: Account;
  private readonly records = new Map<string, HistoryEntry>();
  private readonly unsubscribe: () => void;
  private readonly ports: UpdatePorts;
  private readonly history: History;
  private readonly now: () => number;
  private readonly publish: (next:PinUpdatesSnapshot) => void;
  private pins: NappletDescriptor[] = [];
  private manualOnly = true;
  private loaded = false;
  private saving = false;
  private disposed = false;
  private foreground = false;
  private error?: string;
  private timer?: ReturnType<typeof setTimeout>;
  private flight?: AbortController;

  constructor(ports: UpdatePorts, history: History, now: () => number, publish: (next:PinUpdatesSnapshot) => void) {
    this.ports = ports;
    this.history = history;
    this.now = now;
    this.publish = publish;
    this.account = ports.identity.sessionAuthority();
    const workspace = ports.identity.getSnapshot().session.workspace;
    this.pins = eligiblePins(workspace.getSnapshot().workspace.pins ?? []);
    this.unsubscribe = workspace.subscribe(() => this.syncPins(workspace.getSnapshot().workspace.pins ?? []));
    this.refresh();
    void this.restore();
  }

  private current() {
    if (this.disposed) return false;
    try {
      this.account.assertActive();
      return !this.ports.identity.getSnapshot().session.workspace.getSnapshot().error;
    } catch { return false; }
  }

  private refresh() {
    if (!this.current()) return;
    const entries = this.pins.map(pin => {
      const record = this.records.get(installedKey(pin));
      return {pin,checkedAt:record?.checkedAt, failed:!!record?.failures, eventId:record?.eventId};
    });
    this.publish({entries,manualOnly:this.manualOnly,busy:!this.loaded || !!this.flight || this.saving,error:this.error});
  }

  private pause() {
    clearTimeout(this.timer);
    this.flight?.abort();
    this.flight = undefined;
  }

  private canScan() {
    return this.current() && this.foreground && this.loaded && !this.saving && !this.flight && this.pins.length > 0;
  }

  private schedule() {
    clearTimeout(this.timer);
    if (!this.canScan() || this.manualOnly) return;
    const time = this.now();
    const next = Math.min(...this.pins.map(pin => due(this.records.get(installedKey(pin)),time)));
    this.timer = setTimeout(() => { void this.scan(false); }, Math.max(1000, Math.min(DAY, next - time)));
  }

  private syncPins(all: readonly NappletDescriptor[]) {
    const latest = eligiblePins(all);
    if (latest.length === this.pins.length && latest.every((pin,index) => pin === this.pins[index])) return;
    this.pause();
    this.pins = latest;
    const keys = new Set(this.pins.map(installedKey));
    for (const key of this.records.keys()) if (!keys.has(key)) this.records.delete(key);
    this.refresh();
    this.schedule();
  }

  private async restore() {
    try {
      const saved = await this.history.read(this.account,this.now());
      if (!this.current()) return;
      this.manualOnly = saved.manualOnly;
      const keys = new Set(this.pins.map(installedKey));
      for (const row of saved.records) if (keys.has(row.key)) this.records.set(row.key,row);
    } catch {
      this.error = 'Couldn’t read update preferences. Automatic checks are paused.';
    } finally {
      this.loaded = true;
      this.refresh();
      this.schedule();
    }
  }

  private save() {
    const records = this.pins.flatMap(pin => this.records.get(installedKey(pin)) ?? []);
    return this.history.write(this.account,{manualOnly:this.manualOnly,records});
  }

  async scan(force: boolean) {
    if (!this.canScan() || (!force && this.manualOnly)) return;
    const time = this.now();
    const pending = this.pins.filter(pin => force || due(this.records.get(installedKey(pin)),time) <= time);
    if (!pending.length) { this.schedule(); return; }
    const controller = new AbortController();
    this.flight = controller;
    this.error = undefined;
    this.refresh();
    const active = () => {
      if (!this.current() || this.flight !== controller || !this.foreground) throw new Error('Update scan stopped');
    };
    try {
      while (pending.length) {
        active();
        const batch = pending.splice(0,UPDATE_BATCH_SIZE);
        const results = await checkBatch(this.ports,this.account,batch,this.records,controller.signal,active,this.now)
          .catch(() => batch.map(pin => retryUpdate(pin,this.records.get(installedKey(pin)),this.now())));
        active();
        for (const row of results) this.records.set(row.key,row);
        this.refresh();
        try { await this.save(); }
        catch { if (this.flight === controller) this.error = 'Update history could not be saved.'; }
        if (pending.length) await new Promise<void>(resolve => setTimeout(resolve, 16));
      }
    } catch { /* A foreground, identity or pin transition cancelled the sweep. */ }
    finally {
      if (this.flight === controller) {
        this.flight = undefined;
        this.refresh();
        this.schedule();
      }
    }
  }

  async setManualOnly(value:boolean) {
    if (!this.current() || this.saving || !this.loaded || value === this.manualOnly) return;
    this.pause();
    this.manualOnly = value;
    this.saving = true;
    this.error = undefined;
    this.refresh();
    try { await this.save(); }
    catch {
      this.manualOnly = true;
      this.error = 'Couldn’t save update preferences. Automatic checks are paused for this session.';
    }
    this.saving = false;
    this.refresh();
    this.schedule();
  }

  setForeground(value:boolean) {
    this.foreground = value;
    if (!value) this.pause();
    this.refresh();
    this.schedule();
  }

  release() {
    this.disposed = true;
    this.unsubscribe();
    this.pause();
    this.publish(NO_UPDATES);
  }
}

/** React controls visibility. Account, revision list and destinations come from the trusted owner. */
export function createPinUpdates(ports: UpdatePorts, now = Date.now) {
  const history = createUpdateHistory(ports.sqlite);
  const listeners = new Set<() => void>();
  let state = NO_UPDATES;
  let session: UpdateSession | undefined;
  function publish(next: PinUpdatesSnapshot) {
    state = next;
    for (const listener of listeners) listener();
  }
  return {
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    getSnapshot: () => state,
    start() { session?.release(); session = new UpdateSession(ports,history,now,publish); },
    stop() { session?.release(); session = undefined; },
    foreground(value:boolean) { session?.setForeground(value); },
    checkNow: () => session?.scan(true),
    setManualOnly: (value:boolean) => session?.setManualOnly(value),
  };
}
