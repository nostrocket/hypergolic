import type {NappletMessage} from '@kehto/runtime';
import {parseRelayClose, parseRelaySubscribe} from '../../src/network/relay-subscription-contract';
import {verifyQueryEvent} from '../../src/network/relay-query-contract';
import {secureUuidV4} from './secure-random-compat';
import type {createNativeClient} from './native-client';

type Request = ReturnType<typeof createNativeClient>['request'];
const privateAddress = (value:unknown): value is string => typeof value === 'string' && /^neighborhood:/i.test(value);

/** Local subscriptions are claimed before public relay validation or dispatch. */
export function createNeighborSession(domains:readonly string[], request:Request, send:(message:object)=>void, live:()=>boolean) {
  const subscriptions = new Map<string,{timer:number}>();
  let closed = false;
  const publish = (message:object) => { if (!closed && live()) send(message); };
  const localRequest = (type:string, fields:Record<string,unknown>) => request({type,id:secureUuidV4(),...fields} as NappletMessage);
  function retire(subId:string, reason?:string) {
    const row = subscriptions.get(subId);
    if (!row) return;
    clearTimeout(row.timer);
    subscriptions.delete(subId);
    void localRequest('neighbor.close',{subId}).catch(() => {});
    if (reason) publish({type:'relay.closed',subId,reason});
  }
  async function start(row:Record<string,unknown>) {
    const {relay:address,...source} = row;
    const {id,subId,filters} = parseRelaySubscribe(source);
    if (!domains.includes('neighbor') || !domains.includes('relay') || subscriptions.has(subId) || subscriptions.size >= 3 || !privateAddress(address) || address.length > 512) throw Error('denied');
    const subscription = {timer:0};
    subscriptions.set(subId,subscription);
    const current = () => !closed && live() && subscriptions.get(subId) === subscription;
    async function poll() {
      if (!current()) return;
      try {
        const batch = await localRequest('neighbor.poll',{subId}) as NappletMessage & {error?:unknown;events?:unknown};
        if (!current()) return;
        if (batch.error || !Array.isArray(batch.events) || batch.events.length > 128) throw Error('unavailable');
        for (const value of batch.events) {
          const event = verifyQueryEvent(value,filters,'live');
          if (event) publish({type:'relay.event',subId,result:{event}});
        }
        subscription.timer = window.setTimeout(() => void poll(),400);
      } catch { if (current()) retire(subId,'nearby subscription closed'); }
    }
    try {
      const result = await request({type:'neighbor.subscribe',id,subId,filters,address} as NappletMessage);
      if (!current()) return;
      if ('error' in result) throw Error('unavailable');
      publish({type:'relay.eose',subId});
      void poll();
    } catch { if (current()) retire(subId,'nearby subscription unavailable'); }
  }
  return {
    receive(raw:unknown):boolean {
      if (!raw || typeof raw !== 'object') return false;
      const row = raw as Record<string,unknown>;
      const {type,id,subId} = row;
      if (type === 'outbox.publish' && row.options && typeof row.options === 'object') {
        const options = row.options as Record<string,unknown>;
        if (Array.isArray(options.relays) && options.relays.some(privateAddress)) {
          if (!live() || closed || typeof id !== 'string' || !id || id.length > 128) return true;
          const deny = () => publish({type:'outbox.publish.result',id,ok:false,error:'nearby publication denied'});
          if (!domains.includes('neighbor') || !domains.includes('outbox') || options.relays.length !== 1 || options.toOutbox !== false) deny();
          else void request({...row,type,id} as NappletMessage).then(publish,deny);
          return true;
        }
      }
      if (type === 'relay.subscribe' && privateAddress(row.relay)) {
        if (live() && !closed) void start(row).catch(() => { if (typeof subId === 'string') publish({type:'relay.closed',subId,reason:'invalid nearby subscription'}); });
        return true;
      }
      if (type === 'relay.close' && typeof subId === 'string' && subscriptions.has(subId)) {
        try { parseRelayClose(row); retire(subId); } catch { /* An invalid close cannot revoke another request. */ }
        return true;
      }
      if (typeof type !== 'string' || !type.startsWith('neighbor.')) return false;
      if (!live() || closed || typeof id !== 'string' || !id || id.length > 128) return true;
      if (!domains.includes('neighbor') || (type !== 'neighbor.info' && type !== 'neighbor.list') || Object.keys(row).length !== 2) {
        publish({type:type+'.result',id,error:'unsupported'});return true;
      }
      void request({type,id} as NappletMessage).then(publish,() => publish({type:type+'.result',id,error:'denied'}));
      return true;
    },
    close() { closed = true; for (const subId of subscriptions.keys()) retire(subId); },
  };
}
