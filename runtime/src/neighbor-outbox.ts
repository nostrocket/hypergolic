import type {NappletMessage} from '@kehto/runtime';
import {parseOutboxClose} from '../../src/outbox/subscription-contract';
import {secureUuidV4} from './secure-random-compat';
import type {createNativeClient} from './native-client';

const privateTarget = (value: unknown) => typeof value === 'string' && /^neighborhood:/i.test(value);
type Request = ReturnType<typeof createNativeClient>['request'];

export function createNeighborOutbox(domains: readonly string[], request: Request, deliver: (value: object) => void, live: () => boolean) {
  const subscriptions = new Map<string, {timer: number; token: string}>();
  const post = (value: object) => { if (live()) deliver(value); };
  async function call(type: string, fields: Record<string, unknown>, current?: () => boolean): Promise<Record<string, unknown>> {
    const result = await request({type, id: secureUuidV4(), ...fields} as NappletMessage, undefined, undefined, current);
    return {...result};
  }

  function retire(id: string, reason?: string) {
    const sub = subscriptions.get(id);
    if (!sub) return;
    subscriptions.delete(id);
    clearTimeout(sub.timer);
    void call('neighbor.outboxClose', {token: sub.token}).catch(() => {});
    if (reason) post({type: 'outbox.closed', subId: id, reason});
  }

  async function subscribe(payload: Record<string, unknown>, subId: string) {
    if (subscriptions.has(subId) || subscriptions.size >= 3) {
      post({type:'outbox.closed', subId, reason:'invalid nearby subscription'}); return;
    }
    const sub = {token: secureUuidV4(), timer: 0};
    subscriptions.set(subId, sub);
    const current = () => live() && subscriptions.get(subId) === sub;
    function events(result: Record<string, unknown>) {
      if (result.error || !Array.isArray(result.events)) throw Error('Nearby subscription closed.');
      for (const event of result.events) post({type:'outbox.event', subId, result:{event}});
    }
    async function poll() {
      if (!current()) return;
      try {
        const result = await call('neighbor.outboxPoll', {token:sub.token}, current);
        if (!current()) return;
        if (result.error === 'revoked') { retire(subId, 'revoked'); return; }
        events(result);
        sub.timer = window.setTimeout(() => void poll(), 400);
      } catch { if (current()) retire(subId, 'nearby subscription closed'); }
    }
    try {
      const result = await call('neighbor.outboxStart', {token:sub.token, payload});
      if (!current()) return;
      if (result.error === 'revoked') { retire(subId, 'revoked'); return; }
      events(result);
      void poll();
    } catch { if (current()) retire(subId, 'nearby subscription unavailable'); }
  }

  return {
    receive(row: Record<string, unknown>): boolean {
      const {type, id, subId} = row;
      if (type === 'outbox.close' && typeof subId === 'string' && subscriptions.has(subId)) {
        try { parseOutboxClose(row); retire(subId); } catch { /* Keep the existing subscription. */ }
        return true;
      }
      if (type !== 'outbox.query' && type !== 'outbox.getEvent' && type !== 'outbox.subscribe') return false;
      const options = row.options as {relays?:unknown} | null;
      const relays = options?.relays;
      if (!(Array.isArray(relays) ? relays.some(privateTarget) : privateTarget(relays))) return false;
      if (!live() || typeof id !== 'string' || !id || id.length > 128) return true;
      const authorized = domains.includes('neighbor') && domains.includes('outbox');
      if (type === 'outbox.subscribe') {
        if (typeof subId === 'string' && subId.length > 0 && subId.length <= 128) {
          if (authorized) void subscribe(row, subId);
          else post({type:'outbox.closed', subId, reason:'policy denied'});
        }
      } else {
        const fail = (error: string) => post({type:type + '.result', id, error, ...(type === 'outbox.query' ? {events:[]} : {})});
        if (!authorized) fail('policy denied');
        else void call('neighbor.outboxRead', {payload:row}).then(result => {
          if (result.error && type === 'outbox.query' && !Array.isArray(result.events)) { fail(String(result.error)); return; }
          const {type: _type, id: _id, ...fields} = result;
          post({...fields, type:type + '.result', id});
        }).catch(() => fail('nearby read unavailable'));
      }
      return true;
    },
    close() { for (const id of subscriptions.keys()) retire(id, 'revoked'); },
  };
}
