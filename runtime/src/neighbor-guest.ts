import type {GuestBindingTransport} from './guest-port';

/** Experiment binding for the private MessagePort of a reviewed NIP-5D document. */
export function installNeighborFacade(wire: GuestBindingTransport, newId: () => string) {
  const guest = window as Window & {napplet?: {neighbor?: object}};
  const pending = new Map<string,{type:string;field:string;resolve(value:unknown):void;reject(error:Error):void;timer:number}>();
  const detach = wire.listen(value => {
    if (!value || typeof value !== 'object') return;
    const message = value as Record<string,unknown>;
    if (typeof message.id !== 'string') return;
    const row = pending.get(message.id);
    if (!row || message.type !== row.type + '.result') return;
    pending.delete(message.id);
    clearTimeout(row.timer);
    if (typeof message.error === 'string') row.reject(Error(message.error));
    else row.resolve(message[row.field]);
  });
  function call(type:string, field:string) {
    if (pending.size >= 4) return Promise.reject(Error('busy'));
    const id = newId();
    return new Promise((resolve,reject) => {
      const timer = window.setTimeout(() => {pending.delete(id); reject(Error('unavailable'));}, 28_000);
      pending.set(id, {type,field,resolve,reject,timer});
      wire.send({type,id});
    });
  }
  guest.napplet = {...guest.napplet, neighbor: Object.freeze({
    info: () => call('neighbor.info','info'), list: () => call('neighbor.list','neighborhoods'),
  })};
  window.addEventListener('pagehide', () => {
    detach();
    for (const row of pending.values()) {clearTimeout(row.timer);row.reject(Error('cancelled'));}
    pending.clear();
  }, {once:true});
}
