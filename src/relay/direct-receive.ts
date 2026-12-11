import type {RelayQueryService} from '../network/native-relay-query.ts';
import {QUERY_LIMITS, verifyQueryEvent, type QueryFilter} from '../network/relay-query-contract.ts';
import type {NostrEvent} from 'nostr-tools/pure';
import type {IdentityPermissionPort} from '../identity/identity-service.ts';
import {allowsReviewedData} from '../runtime/reviewed-data-access.ts';
import type {NativeRegistration} from '../runtime/capability-protocol.ts';
import {directPlaintext, directRecipient, directScheme} from './direct-contract.ts';

type Decrypt = {
  supported(user: string): Promise<boolean>;
  decrypt(user: string, event: NostrEvent, active: () => void): Promise<string>;
};

export function createDirectReceiver(crypto: Decrypt, permissions: IdentityPermissionPort | undefined) {
  return async (owner: NativeRegistration, signal: AbortSignal, assertActive: () => void, revoke: () => void) => {
    const live = () => {
      if (signal.aborted) throw Error('direct-message access closed');
      assertActive();
    };
    live();
    if (!allowsReviewedData(owner, 'relay') || !permissions || !await crypto.supported(owner.user)) {
      throw Error('selected signer cannot decrypt');
    }
    live();
    const check = await permissions.authorize(owner, signal, live, revoke, 'relay-direct');
    const active = () => { live(); check(); };
    active();
    return Object.freeze({active, async open(event: NostrEvent) {
      active();
      try {
        const recipient = directRecipient(event);
        if (recipient !== owner.user) return null;
        directScheme(event.content);
        const plaintext = directPlaintext(await crypto.decrypt(owner.user, event, active));
        active();
        return Object.freeze({recipient, plaintext});
      } catch {
        active();
        return null;
      }
    }});
  };
}

/** Bind every explicit kind 4 filter to the native-selected recipient before using a relay. */
export function directRecipientFilters(filters: readonly QueryFilter[], user: string): readonly QueryFilter[] {
  if (filters.some(filter => filter['#p'] !== undefined &&
    (!Array.isArray(filter['#p']) || filter['#p'].length !== 1 || filter['#p'][0] !== user))) {
    throw Error('direct-message recipient denied');
  }
  return Object.freeze(filters.map(filter => Object.freeze({...filter, '#p': Object.freeze([user])})));
}

export async function queryDirectMessages(owner: NativeRegistration, filters: readonly QueryFilter[], queries: RelayQueryService,
  receive: ReturnType<typeof createDirectReceiver>, signal: AbortSignal, active: () => void, allowAuthor: (author: string) => boolean) {
  const scoped = directRecipientFilters(filters, owner.user);
  const controller = new AbortController();
  const stop = () => controller.abort();
  signal.addEventListener('abort', stop, {once:true});
  if (signal.aborted) stop();
  try {
    const reader = await receive(owner,controller.signal,active,stop);
    const rows = await queries.query(scoped,controller.signal,reader.active,false);
    reader.active();
    const events = [];
    for (const row of rows.slice(0,QUERY_LIMITS.events)) {
      const event = verifyQueryEvent(row.event, scoped);
      if (!allowAuthor(event.pubkey)) continue;
      const direct = await reader.open(event);
      reader.active();
      if (direct && allowAuthor(event.pubkey)) events.push(Object.freeze({event,direct}));
    }
    return Object.freeze(events);
  } finally {
    signal.removeEventListener('abort',stop);
    stop();
  }
}
