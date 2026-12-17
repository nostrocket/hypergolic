import {neighborOperations, parseNeighborRequest} from '../../src/neighbor/wire';
import {createNeighborOutbox} from './neighbor-outbox';
import {observeNeighborChanges} from './neighbor-events';
import type {NappletMessage} from '@kehto/runtime';
import {parseRelayClose, parseRelaySubscribe} from '../../src/network/relay-subscription-contract';
import {verifyQueryEvent} from '../../src/network/relay-query-contract';
import {secureUuidV4} from './secure-random-compat';
import type {createNativeClient} from './native-client';

type Request = ReturnType<typeof createNativeClient>['request'];
const privateAddress = (value:unknown): value is string => typeof value === 'string' && /^neighborhood:/i.test(value);

function createNeighborRelay(domains:readonly string[], request:Request, publish:(message:object)=>void,
  live:()=>boolean, localRequest:(type:string,fields:Record<string,unknown>,current?:()=>boolean)=>Promise<NappletMessage>) {
  const subscriptions = new Map<string,{timer:number;token:string}>();
  function retire(subId:string, reason?:string) {
    const row = subscriptions.get(subId);
    if (!row) return;
    clearTimeout(row.timer);
    subscriptions.delete(subId);
    void localRequest('neighbor.close',{subId:row.token}).catch(() => {});
    if (reason) publish({type:'relay.closed',subId,reason});
  }
  async function start(row:Record<string,unknown>) {
    const {relay:address,...source} = row;
    const {id,subId,filters} = parseRelaySubscribe(source);
    if (!domains.includes('neighbor') || !domains.includes('relay') || subscriptions.has(subId) || subscriptions.size >= 3 || !privateAddress(address) || address.length > 512) throw Error('denied');
    const subscription = {timer:0,token:secureUuidV4()};
    subscriptions.set(subId,subscription);
    const current = () => live() && subscriptions.get(subId) === subscription;
    async function poll() {
      if (!current()) return;
      try {
        const batch = await localRequest('neighbor.poll',{subId:subscription.token},current) as NappletMessage & {error?:unknown;events?:unknown};
        if (!current()) return;
        if (batch.error === 'revoked') { retire(subId, 'revoked'); return; }
        if (batch.error || !Array.isArray(batch.events) || batch.events.length > 128) throw Error('unavailable');
        for (const value of batch.events) {
          const event = verifyQueryEvent(value,filters,'live');
          if (event) publish({type:'relay.event',subId,result:{event}});
        }
        subscription.timer = window.setTimeout(() => void poll(),400);
      } catch { if (current()) retire(subId,'nearby subscription closed'); }
    }
    try {
      const result = await request({type:'neighbor.subscribe',id,subId:subscription.token,filters,address} as NappletMessage);
      if (!current()) return;
      if ('error' in result) {
        if (result.error === 'revoked') { retire(subId, 'revoked'); return; }
        throw Error('unavailable');
      }
      if ('events' in result && Array.isArray(result.events)) for (const raw of result.events) {
        const event = verifyQueryEvent(raw, filters, 'stored');
        publish({type:'relay.event', subId, result:{event}});
      }
      publish({type:'relay.eose',subId});
      void poll();
    } catch { if (current()) retire(subId,'nearby subscription unavailable'); }
  }
  return {
    receive(row:Record<string,unknown>) {
      const {type,subId} = row;
      if (type === 'relay.subscribe' && privateAddress(row.relay)) {
        if (live()) void start(row).catch(() => { if (typeof subId === 'string') publish({type:'relay.closed',subId,reason:'invalid nearby subscription'}); });
        return true;
      }
      if (type === 'relay.close' && typeof subId === 'string' && subscriptions.has(subId)) {
        try { parseRelayClose(row); retire(subId); } catch { /* An invalid close cannot revoke another request. */ }
        return true;
      }
      return false;
    },
    close() { for (const subId of subscriptions.keys()) retire(subId, 'revoked'); },
  };
}

/** Local subscriptions are claimed before public relay validation or dispatch. */
export function createNeighborSession(domains:readonly string[], request:Request, send:(message:object)=>void, live:()=>boolean) {
  let closed = false;
  const currentSession = () => !closed && live();
  const publish = (message:object) => { if (currentSession()) send(message); };
  const outbox = createNeighborOutbox(domains, request, send, currentSession);
  const localRequest = (type:string, fields:Record<string,unknown>, current?:()=>boolean) =>
    request({type,id:secureUuidV4(),...fields} as NappletMessage, undefined, undefined, current);
  const relay = createNeighborRelay(domains, request, publish, currentSession, localRequest);
  const changes = observeNeighborChanges((type, listener, current) => localRequest(type, {listener}, current), secureUuidV4, publish, currentSession);
  return {
    receive(raw:unknown):boolean {
      if (!raw || typeof raw !== 'object') return false;
      const row = raw as Record<string,unknown>;
      if (outbox.receive(row)) return true;
      const {type,id} = row;
      if (type === 'hypergolic.neighbor.listen' || type === 'hypergolic.neighbor.unlisten') {
        if (!closed && live() && domains.includes('neighbor') && Object.keys(row).length === 1) {
          if (type === 'hypergolic.neighbor.listen') changes.start(); else changes.stop();
        }
        return true;
      }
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
      if (relay.receive(row)) return true;
      if (typeof type !== 'string' || !type.startsWith('neighbor.')) return false;
      if (!live() || closed || typeof id !== 'string' || !id || id.length > 128) return true;
      if (!domains.includes('neighbor') || !neighborOperations.has(type)) {
        publish({type:type+'.result',id,error:domains.includes('neighbor') ? 'unsupported' : 'denied'});return true;
      }
      try {
        const operation = parseNeighborRequest(row);
        void request(operation as NappletMessage, undefined, undefined, currentSession).then(publish, () => publish({type:type+'.result',id,error:'denied'}));
      } catch { publish({type:type+'.result',id,error:'invalid'}); }
      return true;
    },
    close() { outbox.close(); changes.stop(); relay.close(); closed = true; },
  };
}
