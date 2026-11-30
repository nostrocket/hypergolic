import type {NeighborEvent} from './catalog-types.ts';

/** A document's listener owns its queue and can cancel an outstanding wait on teardown. */
export class NeighborChanges {
  private pending = new Map<string, NeighborEvent>();
  private wake: (() => void) | undefined;
  private closed = false;
  private stop: () => void;

  constructor(observe: (receive: (event: NeighborEvent) => void) => () => void) {
    this.stop = observe(event => {
      if (this.closed) return;
      const key = JSON.stringify([event.type, event.neighborhood, 'peer' in event ? event.peer : '', event.change]);
      if (this.pending.size >= 128 && !this.pending.has(key)) this.pending.delete(this.pending.keys().next().value!);
      this.pending.delete(key);
      this.pending.set(key, event);
      this.wake?.();
    });
  }
  async next(active: () => void): Promise<NeighborEvent[]> {
    active();
    if (this.closed || this.wake) throw Error('denied');
    if (!this.pending.size) await new Promise<void>(resolve => {
      const finish = () => { clearTimeout(timer); this.wake = undefined; resolve(); };
      const timer = setTimeout(finish, 3500);
      this.wake = finish;
    });
    active();
    if (this.closed) throw Error('denied');
    const events = [...this.pending.values()];
    this.pending.clear();
    return events;
  }
  close() { this.closed = true; this.stop(); this.pending.clear(); this.wake?.(); }
}
