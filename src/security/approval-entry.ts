import type {DeliveryRecord} from '../outbox/delivery-contract.ts';
import {checkReplacement, replacedList, type ListReplacement} from '../lists/list-replacement.ts';
import type {DeliveryReservation} from '../outbox/durable-delivery.ts';
import type {CatalogRecommendationGuard} from '../napplets/catalog-recommendation.ts';
import {captureOutboxPublicationReceipt} from '../outbox/publication-receipt.ts';
import {captureRelayOutcomes} from './relay-outcomes.ts';
import {captureEventSnapshot, type EventSnapshot} from './event-snapshot.ts';
import type {VerifiedSignedEvent} from './signed-event.ts';
import type {ApprovalEffects, ApprovalItem, ApprovalOrigin, ApprovalSnapshot, EffectAuthority, NativeApprovalLease,
  NativeApprovalLeasePort, TrustedApprovalOwner} from './approval-contract.ts';
import {focusedSigning} from './nearby-signing.ts';

export type Entry = Omit<ApprovalItem, 'replacement'> & { replacement?: ListReplacement; listCheck?: AbortController; delivery?: DeliveryReservation; deliveryRecord?: DeliveryRecord; revalidateRecommendation?: CatalogRecommendationGuard; requestId: string; lease: NativeApprovalLease; controller: AbortController | null; signingPending?: boolean; publicationStarted?: boolean };

export function denied(): never { throw new Error('APPROVAL_DENIED'); }
export function captureOrigin(origin: ApprovalOrigin): ApprovalOrigin {
  return Object.freeze({ sessionId: origin.sessionId, generation: origin.generation, epoch: origin.epoch, user: origin.user,
    publisher: origin.publisher, appId: origin.appId, version: origin.version, instanceId: origin.instanceId });
}
export function recommendationScope(event: EventSnapshot, guard: CatalogRecommendationGuard): Pick<ApprovalItem, 'event' | 'recommendationExcludedRelays'> {
  if (guard.destinations === undefined && guard.excludedRelays === undefined) return {event};
  const narrowed = captureEventSnapshot(event.event, event.selectedPubkey, guard.destinations);
  const excluded = captureEventSnapshot(event.event, event.selectedPubkey, guard.excludedRelays).destinations;
  const kept = new Set(narrowed.destinations), omitted = new Set(excluded);
  if (kept.size + omitted.size !== event.destinations.length || narrowed.destinations.some(relay => omitted.has(relay)) ||
      JSON.stringify(event.destinations.filter(relay => kept.has(relay))) !== JSON.stringify(narrowed.destinations) ||
      JSON.stringify(event.destinations.filter(relay => omitted.has(relay))) !== JSON.stringify(excluded)) denied();
  return {event: narrowed, recommendationExcludedRelays: excluded};
}
function current(entries: readonly Entry[], focus: string | null, paused: boolean, native: NativeApprovalLeasePort): ApprovalItem | null {
  if (paused || focus === null) return null;
  const entry = entries.find(item => item.origin.sessionId === focus && item.controller === null && native.mayReview(item.lease));
  return entry ? Object.freeze({ id: entry.id, origin: entry.origin, event: entry.event,...(entry.replacement ? {replacement: entry.replacement} : {}),...(entry.bookmarks ? {bookmarks: entry.bookmarks} : {}),...(entry.direct ? {direct:entry.direct} : {}),...(entry.delivery ? {durableDelivery:true as const} : {}),...(entry.conversation && {conversation:entry.conversation}),...(entry.recommendation ? {recommendation:entry.recommendation,recommendationAction:entry.recommendationAction} : {}),...(entry.recommendationExcludedRelays ? {recommendationExcludedRelays:entry.recommendationExcludedRelays} : {}),...(entry.outbox?{outbox:entry.outbox}:{}),...(entry.common?{common:entry.common}:{}),...(entry.appData?{appData:entry.appData}:{}) }) : null;
}

export function queueSnapshot(entries: readonly Entry[], origins: readonly ApprovalOrigin[], native: NativeApprovalLeasePort,
  focus: string | null, paused: boolean, active: boolean, previous: ApprovalSnapshot): ApprovalSnapshot {
  let shown: ApprovalItem | null;
  try { shown = current(entries, focus, paused || !active, native); } catch { shown = null; }
  const sessionSigning = focusedSigning(native, active ? focus : null);
  const next = Object.freeze({
    ...(sessionSigning && {sessionSigning}), focusedSessionId: focus, reviewPaused: paused, current: shown,
    pending: origins.length, waiting: origins.filter(origin => origin.sessionId === focus).length,
    pendingSessionIds: Object.freeze([...new Set(origins.map(origin => origin.sessionId))]),
  });
  if (JSON.stringify(sessionSigning) === JSON.stringify(previous.sessionSigning ?? null) &&
      focus === previous.focusedSessionId && paused === previous.reviewPaused && next.pending === previous.pending &&
      next.waiting === previous.waiting && shown?.id === previous.current?.id &&
      shown?.replacement === previous.current?.replacement && next.pendingSessionIds.join() === previous.pendingSessionIds.join()) return previous;
  return next;
}

/** Reads what a list replacement would remove. Approval waits for the answer. */
export function checkList(entry: Entry, owner: TrustedApprovalOwner, effects: ApprovalEffects, publish: () => void) {
  if (!replacedList(entry.event.event.kind)) return;
  entry.listCheck?.abort();
  const {signal} = entry.listCheck = new AbortController();
  const active = () => { if (signal.aborted) denied(); owner.assertActive(entry.origin, entry.outbox ? 'outbox' : undefined); };
  void checkReplacement(effects.currentLists, entry.origin.user, entry.event.event, signal, active, next => {
    if (signal.aborted) return;
    entry.replacement = next; publish();
  });
}

export async function publishOutbox(native: NativeApprovalLeasePort, entry: Entry, verified: VerifiedSignedEvent,
  execution: EffectAuthority, session: () => boolean) {
  if(!entry.outbox||!native.publishOutbox)denied();
  session();
  const primary=captureRelayOutcomes(await native.publishOutbox(entry.lease,'primary',verified,entry.event.destinations,execution,entry.delivery ? true : undefined),entry.event.destinations,verified.id);execution.assertActive();
  return captureOutboxPublicationReceipt(entry.outbox,verified,primary,session());
}
