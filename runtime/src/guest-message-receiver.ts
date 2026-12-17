import { quotaReply } from './guest-envelope';
import type { createGuestRouting } from './intent-delivery';
import { isKeysMessage, type createKeysSession } from './keys-adapter';
import { mediaRequestId, projectMediaRequest } from './media-wire';
import type { createNativeClient } from './native-client';

type GuestMessageRoutes = Readonly<{
  domains: readonly string[];
  routing: ReturnType<typeof createGuestRouting>;
  keys: ReturnType<typeof createKeysSession> | null;
  intentAddress(value: unknown): boolean;
  incLimit?: (value: unknown) => boolean;
  sendMedia: ReturnType<typeof createNativeClient>['sendMedia'] | null;
  snapshots?: (value:unknown)=>boolean;
  neighbor?: ((value:unknown)=>boolean) | undefined;
  gamepad?: ((value: unknown) => boolean) | undefined;
  files?: ((value:Record<string,unknown>)=>void) | undefined;
  cvm?:((value:unknown)=>void)|null;
  account?(): string | undefined;
  closed(): boolean;
  live(): boolean;
  prepare(value: unknown): void;
  dispatch(event: MessageEvent): void;
}>;
export function handleMediaRequest(value: unknown, sendMedia: GuestMessageRoutes['sendMedia'], reply: (message: object) => void): boolean {
  if (!sendMedia || !value || typeof value !== 'object' || !('type' in value) ||
      typeof value.type !== 'string' || !value.type.startsWith('media.')) return false;
  const request = projectMediaRequest(value);
  if (request && sendMedia(request)) return true;
  if (value.type === 'media.session.create' && 'id' in value) {
    const id = mediaRequestId(value.id);
    if (id) reply({type:'media.session.create.result', id, error:'Unsupported media request.'});
  }
  return true;
}

export function guestMessageReceiver(frame: HTMLIFrameElement, source: Window, routes: GuestMessageRoutes) {
  let operations = 0;
  let windowStart = performance.now();
  return (event: MessageEvent): void => {
    if (routes.closed() || !event.isTrusted || event.source !== source || frame.contentWindow !== source) return;
    if (performance.now() - windowStart > 1000) { operations = 0; windowStart = performance.now(); }
    if (!event.ports.length && event.origin === 'null' && routes.incLimit?.(event.data)) return;
    const type = event.data?.type;
    const cleanup = type === 'gamepad.unsubscribe' || type === 'hypergolic.gamepad.unsubscribe' || type === 'relay.close' || type === 'outbox.close' || type === 'resource.cancel' || type === 'media.session.destroy';
    if (++operations > 64 && (!cleanup || event.ports.length)) {
      for (const port of event.ports) port.close();
      const reply = routes.live() && !event.ports.length && quotaReply(event.data, routes.domains, 'quota-exceeded', routes.account?.());
      if (reply) source.postMessage(reply, '*');
      return;
    }
    if (routes.routing.connect(event)) return;
    if (!event.ports.length && event.origin === 'null') {
      if (!routes.live()) routes.prepare(event.data);
      if (routes.intentAddress(event.data)) return;
    }
    if (isKeysMessage(event.data)) {
      if (routes.live()) routes.keys?.receive(event.data);
      return;
    }
    if (!event.ports.length && (routes.snapshots?.(event.data) || routes.neighbor?.(event.data) || routes.gamepad?.(event.data))) return;
    if (!event.ports.length && routes.live() && handleMediaRequest(event.data, routes.sendMedia, value => source.postMessage(value, '*'))) return;
    if(typeof event.data?.type==='string'&&event.data.type.startsWith('fs.')){routes.files?.(event.data);return;}
    if(typeof event.data?.type==='string'&&event.data.type.startsWith('cvm.')){routes.cvm?.(event.data);return;}
    routes.dispatch(event);
  };
}
