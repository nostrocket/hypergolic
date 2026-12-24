import { CLOSE_CHECK_SERVICE, CLOSE_CHECK_TIMEOUT_MS, IDLE_CHECK, type CloseState } from '../../src/shell/close-check';
import type { GuestBindingTransport } from './guest-transport';

export const PRIVATE_CLOSE_CHECK_SERVICE = 'hypergolic.close-check.v2';

// Local event only. Keep the channel, correlation and caller identity inside the binding.
export function bindCloseCheck(wire: GuestBindingTransport) {
  wire.listen(value => {
    if (!value || typeof value !== 'object' || !('type' in value) || value.type !== 'hypergolic.closeCheck' ||
        !('id' in value) || typeof value.id !== 'string') return;
    let answered = false;
    const respond = (state: CloseState) => {
      if (answered) return;
      answered = true;
      wire.send({type:'hypergolic.closeCheck.result', id:value.id,
        state:state === 'clean' || state === 'dirty' ? state : 'unknown'});
    };
    window.dispatchEvent(new CustomEvent('hypergolic.closeCheck', {detail:{respond}}));
  });
}

/** Handles only a fixed trusted-host control and replies from its captured live guest. */
export function installCloseCheck(source: Window | null, live: () => boolean, report: (id: string, state: CloseState) => void, checkpoint?: Readonly<{idle(): boolean; send(message: object): void}>,
  sendPrivate?: (message: object) => void) {
  let pending: {id: string; deadline: number; timer: number} | null = null;
  const clear = () => { if (pending) window.clearTimeout(pending.timer); pending = null; };
  const finish = (state: CloseState) => {
    const captured = pending;
    clear();
    if (captured && live()) report(captured.id, performance.now() < captured.deadline ? state : 'unknown');
  };
  const receive = (event: MessageEvent) => {
    if (!event.isTrusted || !live()) return;
    const value = event.data;
    if (!value || typeof value !== 'object' || Array.isArray(value)) return;
    if (event.source === window && value.type === 'hypergolic.close-check.request' &&
        Object.keys(value).length === 2 && typeof value.id === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(value.id)) {
      clear();
      const restore = value.id.startsWith('restore-'), save = value.id.startsWith('resume-');
      const timeout = restore ? 15_000 : save || value.id.startsWith(IDLE_CHECK) ? 1_500 : CLOSE_CHECK_TIMEOUT_MS;
      pending = {id: value.id, deadline: performance.now() + timeout,
        timer: window.setTimeout(() => finish('unknown'), timeout)};
      if (save || restore) {
        if (!checkpoint || (save && !checkpoint.idle())) {finish('unknown'); return;}
        checkpoint.send({type: restore ? 'hypergolic.restoreCheckpoint' : 'hypergolic.checkpoint',
          id: restore ? value.id.replace('restore-', 'resume-') : value.id});
      } else {
        const request = {type:'hypergolic.closeCheck', id:value.id};
        if (sendPrivate) sendPrivate(request);
        else if (source) source.postMessage(request, '*');
        else finish('unknown');
      }
    }
  };
  window.addEventListener('message', receive);
  function reply(value: Record<string, unknown>): boolean {
    if (!live() || !pending || pending.id.startsWith('resume-') || pending.id.startsWith('restore-') ||
        value?.type !== 'hypergolic.closeCheck.result' || value.id !== pending.id) return false;
    const state = value.state;
    const valid = !Array.isArray(value) && Object.keys(value).length === 3 &&
      (state === 'clean' || state === 'dirty' || state === 'unknown');
    finish(valid ? state : 'unknown');
    return valid;
  }
  return {
    windowReply(event: MessageEvent): boolean {
      return !sendPrivate && event.isTrusted && event.source === source && event.origin === 'null' &&
        event.ports.length === 0 && reply(event.data);
    },
    portReply(value: Record<string, unknown>) {
      if (sendPrivate) reply(value);
    },
    checkpointResult(value: Record<string, unknown>) {
      if (!live() || !pending || !checkpoint) return;
      const exact = Object.keys(value).length === 3;
      if (pending.id.startsWith('resume-') && value.type === 'hypergolic.checkpoint.result' && value.id === pending.id) {
        finish(exact && value.state === 'saved' && checkpoint.idle() ? 'clean' : 'unknown');
      } else if (pending.id.startsWith('restore-') && value.type === 'hypergolic.restoreCheckpoint.result' &&
          value.id === pending.id.replace('restore-', 'resume-')) finish(exact && value.state === 'restored' ? 'clean' : 'unknown');
    },
    close() { clear(); window.removeEventListener('message', receive); },
  };
}

export { CLOSE_CHECK_SERVICE };
