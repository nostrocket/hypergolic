import type {NappletMessage} from '@kehto/runtime';
import type {GuestBindingTransport} from './guest-port';
import type {createNativeClient} from './native-client';
import {secureUuidV4} from './secure-random-compat';

export function snapshotMethods(domain: string): Readonly<Record<string,string>> {
  return domain === 'catalog' ? {get:'snapshot'} : {
    naps:'naps', services:'services', relays:'relays', eventCache:'status', media:'status',
    nappletStorage:'status', scopes:'scopes', scope:'scope',
  };
}

/** Serialized into the sandbox. Both read-only proposals use a correlated request/result pair. */
export function installSnapshotFacade(wire: GuestBindingTransport | undefined, domain: string, newId: () => string,
  fields: Readonly<Record<string,string>>) {
  const host = window.parent;
  const guest = window as Window & {napplet?: {shell?: {ready(): Promise<unknown>}}};
  type Pending = {type:string; field:string; timer:number; resolve(value: unknown):void; reject(error:Error):void};
  const pending = new Map<string, Pending>();
  let closed = false;
  function receive(raw: unknown) {
    if (!raw || typeof raw !== 'object') return;
    const message = raw as Record<string,unknown>;
    if (typeof message.id !== 'string') return;
    const row = pending.get(message.id);
    if (!row || message.type !== row.type + '.result') return;
    pending.delete(message.id);
    clearTimeout(row.timer);
    if (typeof message.error === 'string') row.reject(Error(message.error));
    else if (Object.hasOwn(message, row.field)) row.resolve(message[row.field]);
    else row.reject(Error('invalid result'));
  }
  const listener = (event: MessageEvent) => { if (event.isTrusted && event.source === host) receive(event.data); };
  const detach = wire?.listen(receive);
  if (!wire) window.addEventListener('message', listener);
  const methods = Object.fromEntries(Object.entries(fields).map(([method, field]) => [method, (name?: string) => {
    if (closed || pending.size >= 4) return Promise.reject(Error('unavailable'));
    const type = domain + '.' + method, id = newId();
    return new Promise((resolve, reject) => {
      const failed = () => { if (pending.delete(id)) reject(Error('unavailable')); };
      const timer = window.setTimeout(failed, 28_000);
      pending.set(id, {type, field, timer, resolve, reject});
      void Promise.resolve(guest.napplet?.shell?.ready()).then(() => {
        if (!pending.has(id)) return;
        const request = method === 'scope' ? {type,id,name} : {type,id};
        if (wire) wire.send(request); else host.postMessage(request, '*');
      }).catch(() => {clearTimeout(timer); failed();});
    });
  }]));
  guest.napplet = {...guest.napplet, [domain]:Object.freeze(methods)};
  window.addEventListener('pagehide', () => {
    closed = true; detach?.(); window.removeEventListener('message', listener);
    for (const row of pending.values()) {clearTimeout(row.timer); row.reject(Error('cancelled'));}
    pending.clear();
  }, {once:true});
}
export function catalogBinding(wire: GuestBindingTransport, install: typeof installSnapshotFacade,
  newId: () => string, methods: typeof snapshotMethods) { install(wire, 'catalog', newId, methods('catalog')); }
export function systemBinding(wire: GuestBindingTransport, install: typeof installSnapshotFacade,
  newId: () => string, methods: typeof snapshotMethods) { install(wire, 'system', newId, methods('system')); }
export function injectSnapshotFacade(html: string, domain: 'catalog' | 'system') {
  const bootstrap = /<script data-kehto-nip5d-injection>[\s\S]*?<\/script>/;
  if (!bootstrap.test(html)) throw Error('Missing shell bootstrap');
  const name = JSON.stringify(domain).replace(/</g, '\\u003c');
  const fields = JSON.stringify(snapshotMethods(domain)).replace(/</g, '\\u003c');
  return html.replace(bootstrap, match => match + '<script>(' + installSnapshotFacade.toString() + ')(undefined,' +
    name + ',' + secureUuidV4.toString() + ',' + fields + ');</script>');
}

export function snapshotReceiver(domains: readonly string[], request: ReturnType<typeof createNativeClient>['request'],
  send: (value:object) => void, live: () => boolean) {
  const allowed = new Set<string>();
  for (const domain of ['catalog', 'system']) if (domains.includes(domain)) {
    for (const method of Object.keys(snapshotMethods(domain))) allowed.add(domain + '.' + method);
  }
  return (raw:unknown) => {
    if (!raw || typeof raw !== 'object') return false;
    const row = raw as Record<string,unknown>;
    const {type, id} = row;
    if (typeof type !== 'string' || !(type.startsWith('catalog.') || type.startsWith('system.'))) return false;
    if (!live() || typeof id !== 'string' || !id || id.length > 128 || new TextEncoder().encode(id).length > 128) return true;
    const scoped = type === 'system.scope';
    const error = (reason:string) => { if (live()) send({type:type + '.result', id, error:reason}); };
    if (!allowed.has(type)) {
      const [domain, method] = type.split('.');
      if (domain && method && type === domain + '.' + method && Object.hasOwn(snapshotMethods(domain), method)) error('policy denied');
      return true;
    }
    if (Object.keys(row).length !== (scoped ? 3 : 2) ||
        (scoped && (typeof row.name !== 'string' || !row.name || row.name.length > 128))) { error(scoped ? 'unknown scope' : 'invalid request'); return true; }
    const message = scoped ? {type, id, name:row.name} : {type,id};
    void request(message as NappletMessage).then(result => {if (live()) send(result);}, () => error('unavailable'));
    return true;
  };
}
