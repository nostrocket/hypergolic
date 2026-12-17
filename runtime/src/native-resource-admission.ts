import type { NappletMessage } from '@kehto/runtime';
import {createNeighborCleanup} from './neighbor-cleanup';

// Resource cancellation uses guest-supplied strings. A neighborhood read never
// shares that namespace, even when both operations happen to have the same id.
type Owner = string | (() => boolean);
type Waiting = { message: NappletMessage; owner: Owner; bytes: number; deadline: number; admitBy: number; timer: number; assertActive(): void;
  resolve(value: NappletMessage): void; reject(error: Error): void };
const unavailable = () => new Error('Native capability unavailable');
/** One bounded FIFO shares ordinary slots without reserving a lease or sequence while waiting. */
export function createReadAdmission(available: () => boolean, post: (message: NappletMessage, remainingMs?: number) => Promise<NappletMessage>,
  onNeighborBusy?: () => void) {
  const cleanup = createNeighborCleanup();
  const waiting: Waiting[] = [], active = new Set<Waiting>();
  let stopped = false, draining = false, bytes = 0;
  const busy = (owner: Owner) => {
    if (typeof owner !== 'string' && owner()) {
      try { onNeighborBusy?.(); } catch { /* Optional diagnostics cannot block settlement. */ }
    }
    return unavailable();
  };
  const remove = (work: Waiting): void => {
    waiting.splice(waiting.indexOf(work), 1); bytes -= work.bytes; window.clearTimeout(work.timer);
  };
  const drain = (): void => {
    if (stopped || draining) return;
    draining = true;
    try {
      // Cleanup needs no new slot while waiting. The next ordinary slot goes
      // to a retired registration before reads, even when their FIFO is full.
      while (available()) {
        const control = cleanup.take();
        if (control) {
          void post(control.message).then(control.resolve, control.reject);
          continue;
        }
        if (!waiting.length) break;
        const work = waiting[0]!; remove(work);
        // A suspended document can receive a release before its overdue timer runs.
        const now = performance.now();
        if (now >= work.admitBy) { work.reject(busy(work.owner)); continue; }
        if (typeof work.owner !== 'string' && !work.owner()) { work.reject(unavailable()); continue; }
        active.add(work);
        try {
          work.assertActive();
          void post(work.message, work.deadline - now).then(work.resolve, work.reject).finally(() => { active.delete(work); drain(); });
        } catch { active.delete(work); work.reject(unavailable()); }
      }
    } finally { draining = false; }
  };
  return {
    released: drain,
    admit: cleanup.admit,
    retire: (message: NappletMessage) => cleanup.retire(message, drain),
    request(message: NappletMessage, owner: Owner, timeoutMs: number, assertActive: () => void = () => {}): Promise<NappletMessage> {
      if (stopped) return Promise.reject(unavailable());
      // Polls are frequent. Keep the uncontended path free of copies and extra timers.
      if (typeof owner !== 'string' && !waiting.length && available()) {
        if (!owner() || timeoutMs <= 0) return Promise.reject(unavailable());
        return post(message, timeoutMs);
      }
      const captured = JSON.stringify(message), size = new TextEncoder().encode(captured).length;
      if (waiting.length >= 16 || size > 256 * 1024 - bytes) return Promise.reject(busy(owner));
      // The shorter admission budget must not truncate a posted read's receipt lifetime.
      const now = performance.now(), wait = Math.min(timeoutMs, typeof owner === 'string' ? 27_000 : 4_000);
      return new Promise((resolve, reject) => {
        const work: Waiting = {message: JSON.parse(captured), owner, bytes: size, deadline: now + timeoutMs, admitBy: now + wait,
          timer: 0, resolve, reject, assertActive};
        work.timer = window.setTimeout(() => { remove(work); reject(busy(owner)); drain(); }, wait);
        waiting.push(work); bytes += size; drain();
      });
    },
    cancel(owner: string): boolean {
      const owned = waiting.filter(work => work.owner === owner);
      const cancellationQueued = owned.some(work => work.message.type === 'resource.cancel');
      const neverPosted = owned.length > 0 && owned.every(work => ['resource.bytes', 'resource.bytesMany', 'resource.info'].includes(work.message.type)) &&
        !Array.from(active).some(work => work.owner === owner);
      // A duplicate cancellation retains the original queued control and its deadline.
      for (const work of owned) if (work.message.type !== 'resource.cancel') { remove(work); work.reject(unavailable()); }
      return neverPosted || cancellationQueued;
    },
    destroy(): void {
      stopped = true;
      cleanup.destroy();
      for (const work of waiting.slice()) { remove(work); work.reject(unavailable()); }
    },
  };
}
