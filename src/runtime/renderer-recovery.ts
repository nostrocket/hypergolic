export type RendererExit = 'crashed' | 'terminated';
export type HostFailure = {type: 'error'; sessionId: string; code: string; generation?: string; rendererExit?: RendererExit};

export function confirmedExit(event: Omit<HostFailure, 'sessionId'>) {
  // Only the native termination callback can attach these fields. A document
  // reporting an error with the same code must never trigger an automatic open.
  return event.code === 'renderer-stopped' && !!event.generation &&
    (event.rendererExit === 'crashed' || event.rendererExit === 'terminated');
}

type Event = HostFailure | {type: 'ready'; sessionId: string; generation?: string} | {type: 'close-check'; sessionId: string};
export type RecoveryAction = 'ignore' | 'forward' | 'reopen' | 'manual';

/** Per loaded card. A replacement must run for a minute before it can auto-recover again. */
export function rendererRecovery(id: string, now = () => performance.now()) {
  let attempt = 0;
  let ready: {generation: string; at: number} | undefined;
  let pending = false;
  return {
    receive(source: number, event: Event): RecoveryAction {
      if (source !== attempt || pending || event.sessionId !== id) return 'ignore';
      if (event.type === 'ready' && event.generation && ready?.generation !== event.generation) {
        ready = {generation: event.generation, at: now()};
      }
      if (event.type !== 'error') return 'forward';
      if (!confirmedExit(event)) { ready = undefined; return 'forward'; }
      if (ready && ready.generation !== event.generation) return 'ignore';
      pending = true;
      return ready && (attempt === 0 || now() - ready.at >= 60_000) ? 'reopen' : 'manual';
    },
    resume(source: number, visible: boolean, foreground: boolean) {
      if (!pending || source !== attempt || !visible || !foreground) return;
      pending = false;
      ready = undefined;
      return ++attempt;
    },
  };
}
