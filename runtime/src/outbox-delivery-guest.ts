import type {GuestBindingTransport} from './guest-port';

/** Installed alongside the ordinary Outbox SDK in the authenticated private frame. */
export function installOutboxDelivery(wire: GuestBindingTransport, newId: () => string) {
  const pending = new Map<string,{type:string;resolve(value:unknown):void;reject(error:Error):void;timer:number}>();
  let closed = false;
  const detach = wire.listen(value => {
    if (!value || typeof value !== 'object') return;
    const message = value as Record<string,unknown>;
    if (typeof message.id !== 'string') return;
    const request = pending.get(message.id);
    if (!request || message.type !== request.type + '.result') return;
    pending.delete(message.id);
    window.clearTimeout(request.timer);
    if (typeof message.error === 'string') request.reject(Error(message.error));
    else request.resolve(message.result);
  });
  function request(type: string, deliveryId: string) {
    if (closed || pending.size >= 8 || typeof deliveryId !== 'string' || !/^[A-Za-z0-9_-]{16,96}$/u.test(deliveryId)) {
      return Promise.reject(Error('delivery unavailable'));
    }
    const id = newId();
    return new Promise((resolve, reject) => {
      const timer = window.setTimeout(() => {pending.delete(id);reject(Error('delivery timeout'));},20_000);
      pending.set(id,{type,resolve,reject,timer});
      try {wire.send({type,id,deliveryId});}
      catch {pending.delete(id);window.clearTimeout(timer);reject(Error('delivery unavailable'));}
    });
  }
  window.addEventListener('pagehide', () => {
    closed = true;
    detach();
    for (const row of pending.values()) {window.clearTimeout(row.timer);row.reject(Error('session closed'));}
    pending.clear();
  }, {once:true});
  Object.defineProperty(window,'hypergolicOutboxDelivery',{
    value:Object.freeze({version:1,
      status:(deliveryId:string) => request('outbox.deliveryStatus',deliveryId),
      cancel:(deliveryId:string) => request('outbox.cancelDelivery',deliveryId),
    }),
  });
}
