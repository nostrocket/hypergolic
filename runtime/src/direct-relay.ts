import {parseRelayQuery, QUERY_LIMITS, verifyQueryEvent} from '../../src/network/relay-query-contract';
import {parseRelayClose, parseRelaySubscribe} from '../../src/network/relay-subscription-contract';
import type {NappletMessage} from '@kehto/runtime';
import {DIRECT_OPERATION, DIRECT_PREPARE, DIRECT_PUBLISH, DIRECT_QUERY, projectVerifiedDirect} from '../../src/relay/direct-contract';
import type {createNativeClient} from './native-client';

export function routeDirectRelay(value: unknown, native: ReturnType<typeof createNativeClient>,
  send: (value: object) => void, live: () => boolean): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const request = value as Record<string, unknown>;
  const direct = Array.isArray(request.filters) && request.filters.some(filter => Array.isArray(filter?.kinds) && filter.kinds.includes(4));
  if (request.type === 'relay.query' && direct) {
    const {id} = request;
    if (typeof id === 'string' && id && new TextEncoder().encode(id).length <= 128) {
      void queryDirect(request, id, native, send, live);
    }
    return true;
  }
  if (request.type === 'relay.subscribe' && direct) {
    try {
      const direct = parseRelaySubscribe({...request, direct:true}, 'relay', true);
      native.subscribe(direct as NappletMessage, message => { if (live()) send(message); }, true);
    } catch {
      try {
        const {subId} = parseRelayClose({type:'relay.close',id:request.id,subId:request.subId});
        if (live()) send({type:'relay.closed', subId, reason:'invalid or unsupported direct-message subscription'});
      } catch { /* An invalid caller identifier has no result recipient. */ }
    }
    return true;
  }
  if (request.type !== DIRECT_OPERATION) return false;
  const {id} = request;
  if (typeof id !== 'string' || !id || new TextEncoder().encode(id).length > 128) return true;
  const reply = (fields: object) => { if (live()) send({...fields, type: DIRECT_OPERATION + '.result', id}); };
  if (new TextEncoder().encode(JSON.stringify(request)).length > 32_000) {
    reply({ok:false, error:'invalid direct-message request'});
    return true;
  }
  void (async () => {
    try {
      const prepared = await native.request({type:DIRECT_PREPARE, id, request} as NappletMessage);
      if (!live()) return;
      if ('error' in prepared || !('event' in prepared)) {
        reply({ok:false, error:'error' in prepared ? prepared.error : 'encrypted publication unavailable'});
        return;
      }
      const result = await native.request({type:DIRECT_PUBLISH,id,event:prepared.event} as NappletMessage,undefined,660_000);
      reply(result);
    } catch { reply({ok:false,error:'encrypted publication unavailable'}); }
  })();
  return true;
}

async function queryDirect(request: Record<string, unknown>, id: string, native: ReturnType<typeof createNativeClient>,
  send: (value: object) => void, live: () => boolean) {
  const base = {type:'relay.query.result',id};
  try {
    const {filters} = parseRelayQuery(request,true);
    const reply = await native.request({type:DIRECT_QUERY,id,filters} as NappletMessage);
    if (!live()) return;
    const events = (reply as {events?: unknown}).events;
    if (!Array.isArray(events) || events.length > QUERY_LIMITS.events) throw Error('Invalid direct-message query result');
    const projected = events.map(row => {
      if (!row?.direct || Object.keys(row).length !== 2 || Object.keys(row.direct).length !== 2 ||
          typeof row.direct.recipient !== 'string') throw Error('Invalid direct-message query result');
      const signed = verifyQueryEvent(row.event, filters);
      return projectVerifiedDirect(signed,row.direct.plaintext,row.direct.recipient);
    });
    send({...base,events:projected});
  } catch { if (live()) send({...base,error:'direct-message query unavailable'}); }
}
