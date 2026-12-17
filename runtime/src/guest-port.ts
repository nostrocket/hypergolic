import {isKeysMessage, type createKeysSession} from './keys-adapter';
import type {ShellBridge} from '@kehto/shell';
import {quotaReply, validEnvelope, rejectEnvelope} from './guest-envelope';
import {claimGuestPort, closeFreshPorts, observePortLifetime} from './port-lifetime';

export type {GuestBindingTransport} from './guest-transport.ts';

/** One guest-created channel per verified frame generation. */
export function createGuestPort(frame: HTMLIFrameElement, source: Window, bridge: ShellBridge,
  domains: readonly string[], account: () => string | undefined, consumeIntent: (receipt: unknown) => void,
  routes: {closeReply(value:Record<string,unknown>):void; intentAddress(value:unknown):boolean; incLimit?: (value:unknown)=>boolean; direct?: ((value: unknown) => boolean) | undefined; snapshots?: (value:unknown)=>boolean; neighbor?: ((value:unknown)=>boolean) | undefined; gamepad?: ((value: unknown) => boolean) | undefined; files?: ((value:Record<string,unknown>)=>void) | undefined; enforcePrivateChannel: boolean; checkpoint: ((value: Record<string, unknown>) => void) | undefined; keys: ReturnType<typeof createKeysSession> | null; media(value: unknown): boolean;
    cvm: ((value: unknown) => void) | null; mesh: ((value: unknown) => boolean) | undefined}, ready: () => void, fail: () => void) {
  let port: MessagePort | undefined;
  let stopObserving: (() => void) | undefined;
  let closed = false;
  let deliveryBarrier: {id:string;done:()=>void} | undefined;
  let operations = 0;
  let started = performance.now();
  const current = () => !closed && frame.isConnected && frame.contentWindow === source;
  const send = (message: unknown) => { if (current()) port?.postMessage(message); };
  return {
    send,
    afterDelivery(done:()=>void) {
      if (!current() || !port || deliveryBarrier) return;
      deliveryBarrier = {id:crypto.randomUUID(),done};
      send({type:'hypergolic.port.ping',id:deliveryBarrier.id});
    },
    receive(event: MessageEvent) {
      if (!current() || !event.isTrusted || event.source !== source) return;
      if (port || event.origin !== 'null' || event.data?.type !== 'napplet.hello' || Object.keys(event.data).length !== 1 || event.ports.length !== 1) {
        closeFreshPorts(event);
        if (!port || routes.enforcePrivateChannel) fail();
        return;
      }
      const connection = event.ports[0]!;
      if (!claimGuestPort(connection)) {fail(); return;}
      port = connection;
      const dispatch = bridge.bindPort(source, event.origin, send);
      stopObserving = observePortLifetime(connection, fail);
      connection.onmessageerror = fail;
      connection.onmessage = message => {
        if (!current() || !message.isTrusted || message.origin !== '') return;
        if (source.length > 0) {closeFreshPorts(message); fail(); return;}
        if (message.ports.length) {closeFreshPorts(message); return;}
        const now = performance.now();
        if (now - started > 1000) { started = now; operations = 0; }
        const value = message.data;
        if (routes.incLimit?.(value)) return;
        if (value?.type === 'hypergolic.port.pong') {
          if (deliveryBarrier && value.id === deliveryBarrier.id) {
            const {done} = deliveryBarrier;
            deliveryBarrier = undefined;
            done();
          }
          return;
        }
        if (value?.type === 'hypergolic.intent.consumed') {
          if (Object.keys(value).length === 2) consumeIntent(value.receipt);
          return;
        }
        if (value?.type === 'hypergolic.closeCheck.result') {
          routes.closeReply(value);
          return;
        }
        const cleanup = value?.type === 'gamepad.unsubscribe' || value?.type === 'hypergolic.gamepad.unsubscribe' || value?.type === 'relay.close' || value?.type === 'outbox.close' || value?.type === 'resource.cancel';
        if (++operations > 64 && !cleanup) {
          const reply = quotaReply(value, domains, 'quota-exceeded', account());
          if (reply) send(reply);
          return;
        }
        if (value?.type === 'hypergolic.checkpoint.result' || value?.type === 'hypergolic.restoreCheckpoint.result') {
          routes.checkpoint?.(value);
          return;
        }
        if (typeof value?.type === 'string' && value.type.startsWith('fs.')) { routes.files?.(value); return; }
        if (isKeysMessage(value)) {
          routes.keys?.receive(value);
          return;
        }
        if (routes.intentAddress(value) || routes.direct?.(value) || routes.snapshots?.(value) || routes.neighbor?.(value) || routes.gamepad?.(value) || routes.mesh?.(value) || routes.media(value)) return;
        if (typeof value?.type === 'string' && value.type.startsWith('cvm.')) {
          routes.cvm?.(value);
          return;
        }
        if (!validEnvelope(value)) {
          rejectEnvelope(message, {postMessage:send}, domains, account());
          return;
        }
        dispatch(value);
      };
      ready();
    },
    close() {
      closed = true;
      deliveryBarrier = undefined;
      if (port) {
        stopObserving?.();
        port.onmessage = null;
        port.onmessageerror = null;
        port.close();
      }
    },
  };
}
