import {nativeRelayReads, type RelayReadQueue} from '../network/relay-read-queue.ts';
import {PublishedLoadError, resolvePublishedManifest, type PublishedLoadOptions} from './loader.ts';
import {measureLookup, type LookupMetrics} from './lookup-measurement.ts';
import {DEFAULT_RELAY_TIMEOUT_MS} from './published-source.ts';

export type {LookupMetrics} from './lookup-measurement.ts';
const unavailable = () => new PublishedLoadError('PUBLISHED_LOOKUP_UNAVAILABLE');
const WALL_LIMIT = 30_000;
const STABLE_MS = 350;

// Subscribe before checking the snapshot. A switch while waiting restarts only the
// quiet period. Neither the operation deadline nor the permission epoch changes.
function waitForPath(queue: RelayReadQueue, signal: AbortSignal, deadline: number, settings: number) {
  return new Promise<void>((resolve, reject) => {
    let stable: ReturnType<typeof setTimeout> | undefined;
    const expiry = setTimeout(cancel, Math.max(0, deadline - performance.now()));
    const detach = queue.observe(check);
    function finish() {
      clearTimeout(expiry);
      clearTimeout(stable);
      detach();
      signal.removeEventListener('abort', cancel);
    }
    function cancel() { finish(); reject(unavailable()); }
    function check() {
      clearTimeout(stable);
      const state = queue.status();
      if (state.settings !== settings || signal.aborted) return cancel();
      if (state.available) stable = setTimeout(() => { finish(); resolve(); }, STABLE_MS);
    }
    signal.addEventListener('abort', cancel, {once: true});
    check();
  });
}

/** One budget for the installed and proposed manifest. Never wrap a user decision or a download. */
export function createInteractiveLookup(progress?: (waiting: boolean) => void,
  report?: (metrics: LookupMetrics) => void, queue: RelayReadQueue = nativeRelayReads) {
  let started: number | undefined;
  let remaining = DEFAULT_RELAY_TIMEOUT_MS;
  const initial = queue.status();
  const metrics: LookupMetrics = {queueMs:0, elapsedMs:0, pathChanges:0, retries:0, attempts:0, peers:0};
  return async (link: unknown, options: PublishedLoadOptions) => {
    const start = started ??= performance.now();
    const deadline = start + WALL_LIMIT;
    const {signal} = options;
    function check() {
      options.assertActive();
      if (signal.aborted || queue.status().settings !== initial.settings ||
          performance.now() >= deadline || remaining <= 0) throw unavailable();
    }
    let wait = !queue.status().available;
    try {
      for (;;) {
        check();
        if (wait) {
          progress?.(true);
          try {
            await waitForPath(queue, signal, deadline, initial.settings);
            check();
          } finally { progress?.(false); }
        }
        const state = queue.status();
        if (!state.available) { wait = true; continue; }
        const child = new AbortController();
        let stopped: number | undefined;
        const cancel = () => {
          stopped ??= performance.now();
          child.abort();
        };
        signal.addEventListener('abort', cancel, {once:true});
        const detach = queue.observe(cancel);
        const began = performance.now();
        const limit = Math.ceil(Math.min(remaining, deadline - began));
        const attempt = measureLookup(child.signal, metrics, start, limit);
        metrics.attempts++;
        const timer = setTimeout(cancel, limit);
        try {
          const manifest = await resolvePublishedManifest(link, {...options, signal: child.signal});
          check();
          if (child.signal.aborted || performance.now() - began > limit) throw unavailable();
          return manifest;
        } catch (error) {
          const switched = queue.status().revision !== state.revision;
          check();
          const transportFailed = error instanceof PublishedLoadError && error.code === 'PUBLISHED_LOOKUP_UNAVAILABLE' &&
            attempt.transient;
          if (metrics.retries || attempt.terminal || (!switched && !transportFailed)) throw error;
          metrics.retries++;
          wait = true;
        } finally {
          clearTimeout(timer);
          signal.removeEventListener('abort', cancel);
          detach();
          remaining -= (stopped ?? performance.now()) - began;
        }
      }
    } finally {
      metrics.elapsedMs = Math.round(performance.now() - start);
      metrics.pathChanges = queue.status().pathChanges - initial.pathChanges;
      report?.({...metrics});
    }
  };
}
