import type {NativePublishedRelayPort} from '../napplets/native-published-relay.ts';

type Priority = 'open' | 'read' | 'background';
type Job = {start(): void; cancel(): void};
const priorities = ['open','read','background'] as const;
// Bound each class separately. An update sweep must never fill the interactive queue.
const waitingLimit = {open: 12, read: 24, background: 4};

/** Both platform owners have four one-shot slots shared by manifest, COUNT, Relay and Outbox reads.
 * Never transfer a ticket, frame or grant between callers. A caller's deadline includes queue time. */
export function createRelayReadQueue() {
  const waiting = {open: new Set<Job>(), read: new Set<Job>(), background: new Set<Job>()};
  let active = 0, background = 0, foreground = true, draining = false, revision = 0;
  const listeners = new Set<() => void>();
  let settings = 0, pathChanges = 0;
  function retire() {
    revision++;
    for (const key of priorities) for (const job of waiting[key]) job.cancel();
    for (const changed of listeners) changed();
  }

  function drain() {
    if (draining || !foreground) return;
    draining = true;
    try {
      // Keep one slot for launches. Do not interrupt a request already on the wire.
      while (foreground && active < 4) {
        const job = waiting.open.values().next().value ??
          (active < 3 ? waiting.read.values().next().value : undefined) ??
          (active < 3 && !background ? waiting.background.values().next().value : undefined);
        if (!job) break;
        job.start();
      }
    } finally { draining = false; }
  }

  function run<T>(priority: Priority, signal: AbortSignal, work: () => Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const queue = waiting[priority];
      function remove() {
        signal.removeEventListener('abort', job.cancel);
        return queue.delete(job);
      }
      const job: Job = {
        cancel() {
          if (remove()) reject(new Error('Relay read cancelled'));
        },
        start() {
          if (!remove()) return;
          active++;
          if (priority === 'background') background++;
          const execute = async () => {
            try {
              if (signal.aborted || !foreground) throw new Error('Relay read cancelled');
              resolve(await work());
            } catch (error) { reject(error); }
            finally {
              active--;
              if (priority === 'background') background--;
              drain();
            }
          };
          void execute();
        },
      };
      if (signal.aborted || !foreground || queue.size >= waitingLimit[priority]) {
        reject(new Error('Relay read unavailable'));
        return;
      }
      queue.add(job);
      signal.addEventListener('abort', job.cancel, {once: true});
      drain();
    });
  }
  return Object.freeze({
    run,
    invalidate() { settings++; retire(); },
    networkChanged() { pathChanges++; },
    status: () => ({available: foreground, revision, settings, pathChanges}),
    observe(changed: () => void) {
      listeners.add(changed);
      return () => { listeners.delete(changed); };
    },
    capture() {
      const expected = revision;
      return () => foreground && expected === revision;
    },
    setForeground(value: boolean) {
      const changed = value !== foreground;
      foreground = value;
      if (!value) retire();
      else if (changed) for (const notify of listeners) notify();
    },
  });
}
export type RelayReadQueue = ReturnType<typeof createRelayReadQueue>;
export const nativeRelayReads = createRelayReadQueue();

/** Only the trusted source selects the class. Cancellation also consumes unclaimed native tickets. */
export function scheduledPublicationPort(port: NativePublishedRelayPort, queue: RelayReadQueue,
  priority: 'open' | 'background', dispatched?: (relay: string) => void): NativePublishedRelayPort {
  const current = queue.capture();
  const pending = new Map<string, AbortController>();
  return {
    newInstanceId: () => port.newInstanceId(),
    async queryPublishedRelay(id, url, wire, sub) {
      const controller = new AbortController();
      pending.set(id, controller);
      let started = false;
      try {
        return await queue.run(priority, controller.signal, () => {
          if (!current()) throw new Error('Stale publication lookup');
          dispatched?.(url);
          started = true;
          return port.queryPublishedRelay(id, url, wire, sub);
        });
      } finally {
        pending.delete(id);
        if (!started && !controller.signal.aborted) port.cancelPublishedRelay(id);
      }
    },
    cancelPublishedRelay(id) {
      pending.get(id)?.abort();
      port.cancelPublishedRelay(id);
    },
    revokeAllPublishedRelay() {
      for (const controller of pending.values()) controller.abort();
      port.revokeAllPublishedRelay();
    },
  };
}
