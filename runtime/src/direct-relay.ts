import {parseRelayClose, parseRelaySubscribe} from '../../src/network/relay-subscription-contract';
import type {NappletMessage} from '@kehto/runtime';
import {DIRECT_OPERATION, DIRECT_PREPARE, DIRECT_PUBLISH} from '../../src/relay/direct-contract';
import type {createNativeClient} from './native-client';

export function routeDirectRelay(value: unknown, native: ReturnType<typeof createNativeClient>,
  send: (value: object) => void, live: () => boolean): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const request = value as Record<string, unknown>;
  if (request.type === 'relay.subscribe' && Array.isArray(request.filters) &&
      request.filters.some(filter => Array.isArray(filter?.kinds) && filter.kinds.includes(4))) {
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
