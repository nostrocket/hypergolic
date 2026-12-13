import type {IdentityDataPort} from '../identity/identity-service.ts';
import type {RelayQueryService} from '../network/native-relay-query.ts';
import {parseRelayQuery} from '../network/relay-query-contract.ts';
import {CapabilityReadBusy, type CapabilityReadAdmission} from '../runtime/capability-read-admission.ts';
import {queryFailure, type CapabilityReply, type CapabilityRequest, type NativeRegistration} from '../runtime/capability-protocol.ts';
import type {RequestHistory} from '../runtime/request-history.ts';
import {allowsReviewedData} from '../runtime/reviewed-data-access.ts';
import {encryptedEvent} from '../security/encrypted-event.ts';
import {utf8Bytes} from '../storage/codec.ts';
import {DIRECT_QUERY} from './direct-contract.ts';
import {queryDirectMessages, type createDirectReceiver} from './direct-receive.ts';

export async function readRelayQuery(request: Extract<CapabilityRequest, {type: 'relay.query'}>, queries: RelayQueryService | undefined, pending: CapabilityReadAdmission, active: () => void, allowAuthor: (author: string) => boolean): Promise<CapabilityReply> {
  if (!queries) return queryFailure(request, 'relay query unavailable or busy')!;
  try {
    const events = await pending.schedule(active, signal => queries.query(request.filters, signal, active, true));
    return {type: 'relay.query.result', id: request.id, events: events.filter(({event}) => !encryptedEvent(event.kind, event.content) && (allowAuthor(event.pubkey)))};
  }
  catch (error) { return queryFailure(request, error instanceof CapabilityReadBusy ? 'relay query unavailable or busy' : 'relay query failed')!; }
}

export async function directQueryReply(row: Record<string, unknown>, registration: NativeRegistration, seen: RequestHistory,
  pending: CapabilityReadAdmission, active: () => void, queries: RelayQueryService | undefined,
  receive: ReturnType<typeof createDirectReceiver> | undefined, identity: IdentityDataPort | undefined) {
  const {id} = row;
  if (typeof id !== 'string' || !id || utf8Bytes(id) > 128) return null;
  const base = {type:DIRECT_QUERY+'.result',id};
  const unavailable = () => JSON.stringify({...base,error:'direct-message query unavailable'});
  if (!allowsReviewedData(registration,'relay') || !queries || !receive || seen.claim(id,DIRECT_QUERY)) return unavailable();
  try {
    const {filters} = parseRelayQuery({...row,type:'relay.query'},true);
    const allowAuthor = (author: string) => identity?.allowsRelayAuthor?.(registration.user,author) ?? true;
    const events = await pending.run(active, signal => queryDirectMessages(registration,filters,queries,receive,signal,active,allowAuthor));
    active();
    return JSON.stringify({...base,events});
  } catch {
    active();
    return unavailable();
  }
}
