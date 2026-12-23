import type {IdentityTransition} from '../security/identity-transition.ts';

/** Slow repeat for a missed event. Code that produces an effect still checks authority itself. */
export const AUTHORITY_FALLBACK_MS = 1000;

/** Scratch only: what caused the last check, and when native or the shell said so. */
export const probe = {via: 'shell', at: 0};
const mark = (via: string, at = Date.now()) => {probe.via = via; probe.at = at;};

/** Tells waiting work to check its authority again. It never grants or removes authority. */
export function createAuthorityEvents(fallbackMs = AUTHORITY_FALLBACK_MS) {
  const checks = new Set<() => void>();
  let timer: ReturnType<typeof setInterval> | null = null;
  const changed = (): void => {
    // A check may start or stop other work, so run only the checks present now.
    const current = Array.from(checks);
    for (const check of current) {
      if (!checks.has(check)) continue;
      try {check();} catch { /* One owner's cleanup cannot stop another's check. */ }
    }
  };
  return Object.freeze({
    changed,
    /** Runs `check` after each event until the returned function is called. */
    watch(check: () => void): () => void {
      const entry = () => check();
      checks.add(entry);
      timer ??= setInterval(() => {mark('timer'); changed();}, fallbackMs);
      return () => {
        checks.delete(entry);
        if (checks.size || timer === null) return;
        clearInterval(timer);
        timer = null;
      };
    },
    /** Aborts `controller` once `assertActive` rejects. */
    abortWith(controller: AbortController, assertActive: () => void): () => void {
      return this.watch(() => {try {assertActive();} catch {controller.abort();}});
    },
  });
}
export type AuthorityEvents = ReturnType<typeof createAuthorityEvents>;

/** One set of checks and one fallback timer for the whole app process. */
export const authorityEvents = createAuthorityEvents();

export interface NativeAuthoritySource {
  addListener(name: 'onAuthorityChanged', listener: (event: {at: number}) => void): {remove(): void};
}

/** Authority depends on the native leases, the account and the open cards. */
export function bindAuthorityEvents(identity: Pick<IdentityTransition, 'getSnapshot' | 'subscribe'>,
  native: NativeAuthoritySource, events: Pick<AuthorityEvents, 'changed'> = authorityEvents): () => void {
  let detach: (() => void) | undefined;
  const observe = () => {
    detach?.();
    detach = identity.getSnapshot().session.workspace.subscribe(() => {mark('shell'); events.changed();});
    mark('shell'); events.changed();
  };
  const listener = native.addListener('onAuthorityChanged', event => {mark('native', event.at); events.changed();});
  const unsubscribe = identity.subscribe(observe);
  observe();
  return () => {listener.remove(); unsubscribe(); detach?.();};
}
