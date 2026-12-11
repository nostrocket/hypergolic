import {sha256 as sha256Digest} from '@noble/hashes/sha2.js';
import {bytesToHex, utf8ToBytes} from '@noble/hashes/utils.js';
import {normalizeRelayUrl} from '../network/relay-settings.ts';
import {captureEventSnapshot} from '../security/event-snapshot.ts';
import {deniedNappletPublication} from '../security/publication-policy.ts';
import {validateSignedEvent, type VerifiedSignedEvent} from '../security/signed-event.ts';
import {publicKey, revision, text} from '../storage/codec.ts';
import {assertOutboxEventFrameFits, checkedDeliveryId, type OutboxPublishRequest} from './publication-contract.ts';

export const DELIVERY_STATUS = 'outbox.deliveryStatus';
export const DELIVERY_CANCEL = 'outbox.cancelDelivery';
export const DELIVERY_PROFILE = 'hypergolic.outbox-delivery/1';
export const DELIVERY_LIFETIME_MS = 24 * 60 * 60_000;
export const DELIVERY_MAX_ATTEMPTS = 6;
type DestinationOutcome = 'accepted' | 'rejected' | 'unknown' | 'cancelled-before-send';

export type DeliveryOwner = Readonly<{user: string; publisher: string; appId: string; version: string}>;
export type DeliveryScope = DeliveryOwner & Readonly<{deliveryId: string}>;
export type DeliveryRecord = Readonly<{
  owner: DeliveryScope;
  requestHash: string;
  grantRevision: number;
  vaultId: string;
  vaultRevision: number;
  created: number;
  next: number | null;
  attempt: number;
  revision: number;
  cancelled: boolean;
  event: VerifiedSignedEvent;
  destinations: readonly string[];
  required: readonly string[];
  outcomes: Readonly<Record<string, DestinationOutcome>>;
}>;
export type DeliveryState = 'pending' | 'delivered' | 'rejected' | 'unconfirmed' | 'cancelled';
export type DeliveryControl = Readonly<{type: typeof DELIVERY_STATUS | typeof DELIVERY_CANCEL; id: string; deliveryId: string}>;

export function parseDeliveryControl(value: Record<string, unknown>): DeliveryControl {
  if (![DELIVERY_STATUS, DELIVERY_CANCEL].includes(String(value.type)) || Object.keys(value).length !== 3) throw Error('invalid delivery request');
  return Object.freeze({type: value.type as DeliveryControl['type'], id: text(value.id, 128), deliveryId: checkedDeliveryId(value.deliveryId)});
}
export function deliveryScope(value: DeliveryScope): DeliveryScope {
  return Object.freeze({user: publicKey(value.user), publisher: publicKey(value.publisher), appId: text(value.appId, 1024),
    version: publicKey(value.version), deliveryId: checkedDeliveryId(value.deliveryId)});
}
export function deliveryKey(scope: DeliveryScope): readonly [string, string, string, string] {
  return [scope.user, scope.publisher, scope.appId, scope.deliveryId];
}
export function requestFingerprint(request: OutboxPublishRequest, owner: DeliveryOwner): string {
  const {event,options} = request;
  // The time, text, tags, and normalized routing intent all participate in idempotency.
  const key = JSON.stringify([event.kind,event.created_at,event.content,event.tags,options.toOutbox,options.toInboxes,options.relays]);
  return bytesToHex(sha256Digest(utf8ToBytes(JSON.stringify([owner.user, owner.publisher, owner.appId, key]))));
}

function publicRelays(value: unknown): readonly string[] {
  if (!Array.isArray(value) || value.length > 16) throw Error('invalid delivery destinations');
  const relays = value.map(relay => new URL(normalizeRelayUrl(relay)).href);
  if (relays.some((relay, index) => relay !== value[index]) || new Set(relays).size !== relays.length) throw Error('invalid delivery destinations');
  return Object.freeze(relays);
}
export function captureDeliveryRecord(value: DeliveryRecord): DeliveryRecord {
  const owner = deliveryScope(value.owner);
  const destinations = publicRelays(value.destinations), required = publicRelays(value.required);
  const allowed = new Set(destinations);
  if (required.some(relay => !allowed.has(relay))) throw Error('invalid required delivery destination');
  const event = value.event;
  const unsigned = {kind: event.kind, created_at: event.created_at, content: event.content, tags: event.tags};
  if (deniedNappletPublication(unsigned.kind, unsigned.content) || JSON.stringify(unsigned).includes('neighborhood:')) throw Error('invalid durable event');
  const snapshot = captureEventSnapshot(unsigned, owner.user, destinations);
  assertOutboxEventFrameFits(snapshot.event, owner.user);
  const signed = validateSignedEvent(snapshot, event);
  const outcomes = Object.entries(value.outcomes);
  if (outcomes.some(([relay, result]) => !allowed.has(relay) || !['accepted','rejected','unknown','cancelled-before-send'].includes(result))) throw Error('invalid delivery outcome');
  if (typeof value.cancelled !== 'boolean' || revision(value.attempt) > DELIVERY_MAX_ATTEMPTS ||
    value.next !== null && revision(value.next) < revision(value.created) || value.cancelled && value.next !== null) throw Error('invalid delivery lifecycle');
  return Object.freeze({owner, requestHash: publicKey(value.requestHash), grantRevision: revision(value.grantRevision),
    vaultId: text(value.vaultId,128), vaultRevision: revision(value.vaultRevision), created: revision(value.created),
    next: value.next, attempt:value.attempt, revision:revision(value.revision), cancelled:value.cancelled,
    event:signed, destinations, required, outcomes:Object.freeze(Object.fromEntries(outcomes))});
}
export function deliveryState(row: DeliveryRecord): DeliveryState {
  const anyAccepted = row.destinations.some(relay => row.outcomes[relay] === 'accepted');
  if (anyAccepted && row.required.every(relay => row.outcomes[relay] === 'accepted')) return 'delivered';
  if (row.cancelled) return 'cancelled';
  if (row.required.some(relay => row.outcomes[relay] === 'rejected')) return 'rejected';
  if (row.next !== null) return 'pending';
  if (row.destinations.every(relay => row.outcomes[relay] === 'rejected')) return 'rejected';
  return 'unconfirmed';
}
export function deliveryStatus(row: DeliveryRecord) {
  return Object.freeze({profile:DELIVERY_PROFILE, deliveryId:row.owner.deliveryId, eventId:row.event.id,
    state:deliveryState(row), relays:row.outcomes});
}
