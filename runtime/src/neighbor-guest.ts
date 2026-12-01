import type {GuestBindingTransport} from './guest-port';
import {secureUuidV4} from './secure-random-compat';

/** Bound to the reviewed document’s transport. */
export function installNeighborFacade(wire: GuestBindingTransport, newId: () => string) {
  const guest = window as Window & {napplet?: {neighbor?: object}};
  const pending = new Map<string, {type: string; field?: string; resolve(value: unknown): void;
    reject(error: Error): void; timer: number}>();
  const handlers = new Set<{handler: (event: unknown) => void}>();
  let closed = false;
  const detach = wire.listen(value => {
    if (!value || typeof value !== 'object') return;
    const message = value as Record<string, unknown>;
    if (message.type === 'neighbor.event') {
      for (const {handler} of handlers) {
        try { handler(message.event); } catch { /* A guest handler does not own the other subscriptions. */ }
      }
      return;
    }
    if (typeof message.id !== 'string') return;
    const row = pending.get(message.id);
    if (!row || message.type !== row.type + '.result') return;
    pending.delete(message.id);
    clearTimeout(row.timer);
    if (typeof message.error === 'string') row.reject(Error(message.error));
    else row.resolve(row.field ? message[row.field] : undefined);
  });
  function call(type: string, fields: Record<string, unknown>, field?: string) {
    if (closed || pending.size >= 8) return Promise.reject(Error('denied'));
    const id = newId();
    return new Promise((resolve, reject) => {
      const timer = window.setTimeout(() => { pending.delete(id); reject(Error('denied')); }, 28_000);
      pending.set(id, {type, ...(field ? {field} : {}), resolve, reject, timer});
      try { wire.send({type, id, ...fields}); }
      catch { clearTimeout(timer); pending.delete(id); reject(Error('invalid')); }
    });
  }
  let readingList: Promise<unknown> | undefined;
  let nextList: Promise<unknown> | undefined;
  function readList() {
    const read = call('neighbor.list', {}, 'neighborhoods');
    readingList = read;
    const settled = () => { if (readingList === read) readingList = undefined; };
    void read.then(settled, settled);
    return read;
  }
  function list() {
    if (closed) return Promise.reject(Error('denied'));
    if (!nextList) {
      if (!readingList) return readList();
      // Reconnection can change several rooms at once. Callers arriving during
      // a read wait for one fresh, separately authorized snapshot.
      const refresh = () => { nextList = undefined; return readList(); };
      nextList = readingList.then(refresh, refresh);
    }
    return nextList.then(rooms => structuredClone(rooms));
  }
  guest.napplet = {...guest.napplet, neighbor: Object.freeze({
    info: () => call('neighbor.info', {}, 'info'),
    list,
    peers: (neighborhood: string) => call('neighbor.peers', {neighborhood}, 'peers'),
    create: (request: object) => call('neighbor.create', {request}, 'neighborhood'),
    invite: (neighborhood: string, candidates?: string[]) =>
      call('neighbor.invite', {neighborhood, ...(candidates === undefined ? {} : {candidates})}, 'result'),
    leave: (neighborhood: string) => call('neighbor.leave', {neighborhood}),
    setOffer: (neighborhood: string, offer: object) => call('neighbor.setOffer', {neighborhood, offer}, 'offer'),
    mute: (neighborhood: string, author: string, muted: boolean) => call('neighbor.mute', {neighborhood, author, muted}),
    onEvent(handler: (event: unknown) => void) {
      if (closed || typeof handler !== 'function' || handlers.size >= 32) throw Error('denied');
      const subscription = {handler};
      handlers.add(subscription);
      if (handlers.size === 1) wire.send({type: 'hypergolic.neighbor.listen'});
      return {close() {
        if (handlers.delete(subscription) && !handlers.size) wire.send({type: 'hypergolic.neighbor.unlisten'});
      }};
    },
  })};
  window.addEventListener('pagehide', () => {
    closed = true;
    if (handlers.size) wire.send({type: 'hypergolic.neighbor.unlisten'});
    handlers.clear();
    detach();
    for (const row of pending.values()) { clearTimeout(row.timer); row.reject(Error('cancelled')); }
    pending.clear();
  }, {once: true});
}

/** A path-manifest guest uses the original parent-window transport for its other domains. */
function legacyNeighborTransport(): GuestBindingTransport {
  const host = window.parent;
  const guest = window as Window & {napplet?: {shell?: {ready(): Promise<unknown>}}};
  let active = true;
  return {
    send(value) {
      void guest.napplet?.shell?.ready().then(() => {
        if (active) host.postMessage(value, '*');
      }).catch(() => { /* Pending requests time out when the shell session closes. */ });
    },
    listen(callback) {
      const receive = (event: MessageEvent) => {
        if (event.isTrusted && event.source === host && !event.ports.length) callback(event.data);
      };
      window.addEventListener('message', receive);
      return () => { active = false; window.removeEventListener('message', receive); };
    },
  };
}

export function injectNeighborFacade(html: string): string {
  const head = /<meta http-equiv="Content-Security-Policy" content="[^"]*">/;
  if (!head.test(html)) throw Error('Neighbor binding requires host CSP');
  const binding = '(' + installNeighborFacade.toString() + ')((' + legacyNeighborTransport.toString() + ')(),' + secureUuidV4.toString() + ');';
  return html.replace(head, value => value + '<script>' + binding + '</script>');
}
