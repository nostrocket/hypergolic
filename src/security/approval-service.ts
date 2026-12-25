import {DIRECT_PUBLISH} from '../relay/direct-contract.ts';
import type {DirectReview} from '../relay/direct-publication.ts';
import type {DeliveryRecord} from '../outbox/delivery-contract.ts';
import {DurableDeliveryError, type DurableDelivery, type DeliveryReservation} from '../outbox/durable-delivery.ts';
import {checkReplacement, replacedList, type ListReplacement} from '../lists/list-replacement.ts';
import {MEMBER_LISTS} from '../lists/public-members.ts';
import {BOOKMARK_PUBLISH} from '../lists/bookmarks-contract.ts';
import {BookmarkMutationError, type BookmarkGuard} from '../lists/bookmark-mutation.ts';
import {LIST_PUBLICATION_PREFIX} from '../lists/napplet-recommendations.ts';
import {deniedNappletPublication} from './publication-policy.ts';
import type {CatalogRecommendationGuard} from '../napplets/catalog-recommendation.ts';
import {AppDataApprovalPreparation} from '../app-data/app-data-preparation.ts';
import {appDataFailure, type AppDataPlanner} from '../app-data/app-data-plan.ts';
import {claimsAppDataTemplate} from '../app-data/app-data-contract.ts';
import {CommonApprovalPreparation} from '../common/social-preparation.ts';
import type {CommonSocialPlanner} from '../common/social-plan.ts';
import {CommonError} from '../common/common-contract.ts';
import type {NativeRegistration} from '../runtime/capability-protocol.ts';
import {focusedSigning, signingForSend, stopSigning} from './nearby-signing.ts';
import {ReviewPause} from './review-pause.ts';
import {SigningForeground, signingHandoffState} from './signing-handoff.ts';
import {OutboxApprovalPreparation,type OutboxPublicationPlanner} from '../outbox/approval-preparation.ts';
import {assertOutboxEventFrameFits} from '../outbox/publication-contract.ts';
import type {OutboxPublicationPlan} from '../outbox/publication-plan.ts';
import {captureOutboxPublicationReceipt,type OutboxPublicationReceipt} from '../outbox/publication-receipt.ts';
import {assertSigningTime, captureEventSnapshot, type EventSnapshot} from './event-snapshot.ts';
import {validateSignedEvent, type VerifiedSignedEvent} from './signed-event.ts';
import {VaultError} from './identity-vault-model.ts';
import {captureRelayOutcomes} from './relay-outcomes.ts';
import type {RelayOutcome} from '../network/relay-service.ts';
import { type ApprovalOrigin, type NativeApprovalLease, type NativeTakenApproval, type NativeApprovalLeasePort, type EffectAuthority, type ApprovalEffects, type TrustedApprovalOwner, type ApprovalItem, type ApprovalReview, type NativeReviewContext, requiresListConfirmation, type ApprovalSnapshot } from './approval-contract.ts';
export { requiresListConfirmation, requiresNewFollowListConfirmation } from './approval-contract.ts';
export type { ApprovalOrigin, NativeApprovalLease, NativeTakenApproval, NativeApprovalLeasePort, EffectAuthority, ApprovalEffects, ApprovalReview, TrustedApprovalOwner, ApprovalItem, ApprovalSnapshot } from './approval-contract.ts';

type Entry = Omit<ApprovalItem, 'replacement'> & { replacement?: ListReplacement; listCheck?: AbortController; delivery?: DeliveryReservation; deliveryRecord?: DeliveryRecord; revalidateRecommendation?: CatalogRecommendationGuard; requestId: string; lease: NativeApprovalLease; controller: AbortController | null; signingPending?: boolean; publicationStarted?: boolean };
const PER_SESSION = 4, GLOBAL = 16;
let nextPresentationId = 0;

export class PublicationUncertainError extends Error {
  constructor() { super('Publication could not be confirmed.'); this.name = 'PublicationUncertainError'; }
}
function denied(): never { throw new Error('APPROVAL_DENIED'); }
function captureOrigin(origin: ApprovalOrigin): ApprovalOrigin {
  return Object.freeze({ sessionId: origin.sessionId, generation: origin.generation, epoch: origin.epoch, user: origin.user,
    publisher: origin.publisher, appId: origin.appId, version: origin.version, instanceId: origin.instanceId });
}
function recommendationScope(event: EventSnapshot, guard: CatalogRecommendationGuard): Pick<ApprovalItem, 'event' | 'recommendationExcludedRelays'> {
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

/** Presentation-only approval queue. Native code owns admission, expiry, keys, and lifecycle authority. */
export class ApprovalService {
  private readonly native: NativeApprovalLeasePort;
  private readonly owner: TrustedApprovalOwner;
  private readonly effects: ApprovalEffects;
  private entries: Entry[] = [];
  private listeners = new Set<() => void>();
  private focusedSessionId: string | null = null;
  private readonly pause = new ReviewPause();
  private readonly foregroundState = new SigningForeground();
  private snapshot: ApprovalSnapshot;
  private readonly preparing:OutboxApprovalPreparation;
  private readonly commonPreparing:CommonApprovalPreparation;
  private readonly appDataPreparing:AppDataApprovalPreparation;
  private readonly appDataPlanner:AppDataPlanner|undefined;
  private readonly commonPlanner:CommonSocialPlanner|undefined;
  private readonly delivery: DurableDelivery | undefined;
  private readonly closeRisks = new Map<string, number>();
  private readonly receipts=new WeakMap<readonly RelayOutcome[],OutboxPublicationReceipt>();
  constructor(native: NativeApprovalLeasePort, owner: TrustedApprovalOwner, effects: ApprovalEffects,planner?:OutboxPublicationPlanner,commonPlanner?:CommonSocialPlanner,appDataPlanner?:AppDataPlanner,delivery?:DurableDelivery) {
    this.commonPlanner=commonPlanner;this.appDataPlanner=appDataPlanner;this.delivery=delivery;
    this.native = native; this.owner = owner; this.effects = effects;
    this.snapshot = Object.freeze({ focusedSessionId: null, reviewPaused: false, current: null, pending: 0, waiting: 0, pendingSessionIds: Object.freeze([]) });
    this.appDataPreparing=new AppDataApprovalPreparation(native,owner,appDataPlanner,()=>this.foregroundState.active,(taken,plan)=>{
      if(nextPresentationId>=Number.MAX_SAFE_INTEGER)denied();
      this.entries.push({requestId:taken.requestId,id:`approval_${++nextPresentationId}`,origin:captureOrigin(taken.origin),event:plan.publication.event,appData:plan,
        ...(plan.route==='outbox'?{outbox:plan.publication}:{}),lease:taken.lease,controller:null});
    },()=>this.publish());
    this.commonPreparing=new CommonApprovalPreparation(native,owner,commonPlanner,()=>this.foregroundState.active,(taken,plan)=>{
      if(nextPresentationId>=Number.MAX_SAFE_INTEGER||!plan.publication)denied();
      this.entries.push({requestId:taken.requestId,id:`approval_${++nextPresentationId}`,origin:captureOrigin(taken.origin),event:plan.publication.event,common:plan,lease:taken.lease,controller:null});
    },()=>this.publish());
    this.preparing=new OutboxApprovalPreparation(native,owner,planner,()=>this.foregroundState.active,(taken,plan,conversation,reservation)=>{
      if(nextPresentationId>=Number.MAX_SAFE_INTEGER)denied();
      this.entries.push({requestId:taken.requestId,id:`approval_${++nextPresentationId}`,origin:captureOrigin(taken.origin),event:plan.event,outbox:plan,...(conversation && {conversation}),...(reservation ? {delivery:reservation} : {}),lease:taken.lease,controller:null});
      this.checkList(this.entries.at(-1)!);
    },()=>this.publish(),delivery);
  }
  subscribe(listener: () => void): () => void { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; }
  getSnapshot = (): ApprovalSnapshot => this.snapshot;
  private pendingOrigins(): ApprovalOrigin[] {
    return [...this.entries.map(entry=>entry.origin),...this.preparing.origins(),...this.commonPreparing.origins(),...this.appDataPreparing.origins()];
  }
  private publish() {
    const origins = this.pendingOrigins();
    if (origins.length === 0 && this.foregroundState.active && this.pause.settle()) {
      try { this.native.resume(); } catch { /* The native queue ends its own empty pause. */ }
    }
    let shown: ApprovalItem | null = null;
    try { shown = current(this.entries, this.focusedSessionId, this.pause.active || !this.foregroundState.active, this.native); } catch { shown = null; }
    const sessionSigning = focusedSigning(this.native, this.foregroundState.active ? this.focusedSessionId : null);
    const next = Object.freeze({ ...(sessionSigning && {sessionSigning}), focusedSessionId: this.focusedSessionId, reviewPaused: this.pause.active, current: shown, pending: origins.length, waiting: origins.filter(origin => origin.sessionId === this.focusedSessionId).length, pendingSessionIds: Object.freeze([...new Set(origins.map(origin => origin.sessionId))]) });
    if (JSON.stringify(sessionSigning) === JSON.stringify(this.snapshot.sessionSigning ?? null) &&
        next.focusedSessionId === this.snapshot.focusedSessionId && next.reviewPaused === this.snapshot.reviewPaused && next.pending === this.snapshot.pending && next.waiting === this.snapshot.waiting && next.current?.id === this.snapshot.current?.id && next.current?.replacement === this.snapshot.current?.replacement && next.pendingSessionIds.join() === this.snapshot.pendingSessionIds.join()) return;
    this.snapshot = next;
    for (const listener of this.listeners) try { listener(); } catch { /* UI observers never hold approval authority. */ }
  }
  /** Reads what a list replacement would remove. Approval waits for the answer. */
  private checkList(entry: Entry) {
    if (!replacedList(entry.event.event.kind)) return;
    entry.listCheck?.abort();
    const {signal} = entry.listCheck = new AbortController();
    const active = () => { if (signal.aborted) denied(); this.owner.assertActive(entry.origin, entry.outbox ? 'outbox' : undefined); };
    void checkReplacement(this.effects.currentLists, entry.origin.user, entry.event.event, signal, active, next => {
      if (signal.aborted) return;
      entry.replacement = next; this.publish();
    });
  }
  private end(entry: Entry, cancel: boolean, response: string | null = null) {
    if (!this.entries.includes(entry)) return;
    if (response === null && entry.publicationStarted) {
      this.closeRisks.set(entry.origin.sessionId, entry.origin.epoch);
      const type = entry.bookmarks ? BOOKMARK_PUBLISH : entry.direct ? DIRECT_PUBLISH : entry.common ? entry.common.request.type : entry.outbox ? 'outbox.publish' : 'relay.publish';
      const error = entry.appData ? 'app-data-publication-unknown' : entry.common ? 'publication-result-unknown' : 'publication result unknown';
      response = JSON.stringify({type:type + '.result', id:entry.requestId, ok:false, error,
        ...(entry.deliveryRecord ? {eventId:entry.deliveryRecord.event.id} : {})});
    }
    this.entries = this.entries.filter(item => item !== entry);
    entry.listCheck?.abort();
    entry.revalidateRecommendation?.release(!entry.publicationStarted);
    entry.bookmarks?.release();
    entry.delivery?.release();
    if(entry.common)this.commonPlanner?.release(entry.common);
    if(entry.appData)this.appDataPlanner?.release(entry.appData);
    try { if (cancel) this.native.cancel(entry.lease); } catch { /* Native lease remains authoritative. */ }
    try { entry.controller?.abort(); } catch { /* Effect cleanup cannot skip native terminal cleanup. */ }
    try { this.native.finish(entry.lease, response); } catch { /* Terminal native cleanup. */ }
  }
  hasCloseRisk(sessionId: string): boolean { return this.closeRisks.has(sessionId) || this.getSnapshot().pendingSessionIds.includes(sessionId); }
  outboxReceipt(results:readonly RelayOutcome[]):OutboxPublicationReceipt|null{return this.receipts.get(results)??null;}
  refresh() {
    this.preparing.refresh();this.commonPreparing.refresh();this.appDataPreparing.refresh();
    for (const entry of this.entries) { try { if (!this.handoffPending(entry) && !this.native.isLive(entry.lease)) this.end(entry, false); } catch { this.end(entry, true); } }
    this.publish();
  }
  enqueue(token: string, destinationsFromTrustedConfig: unknown, expectedOrigin?: ApprovalOrigin,
    bindRecommendation?: (event: EventSnapshot) => CatalogRecommendationGuard | null,
    bindBookmarks?: (id: string, event: EventSnapshot) => BookmarkGuard | null,
    bindDirect?: (owner: NativeRegistration, id: string, template: unknown) => DirectReview | null): boolean {
    this.refresh();
    let taken: NativeTakenApproval | null;
    try { taken = this.native.take(token); } catch { return false; }
    if (!taken) return false;
    let revalidateRecommendation: CatalogRecommendationGuard | undefined;
    let bookmarks: BookmarkGuard | undefined;
    try {
      if (expectedOrigin && Object.keys(captureOrigin(expectedOrigin)).some(key => taken.origin[key as keyof ApprovalOrigin] !== expectedOrigin[key as keyof ApprovalOrigin])) denied();
      this.owner.assertActive(taken.origin,taken.commonRequest?'common':taken.outboxRequest?'outbox':undefined);
      const origins=this.pendingOrigins();
      if(origins.length>=GLOBAL||origins.filter(origin=>origin.sessionId===taken!.origin.sessionId).length>=PER_SESSION)denied();
      if(!taken.privateBookmarks && !taken.direct && claimsAppDataTemplate(taken.event)){
        if(!this.appDataPreparing.start(taken))denied();return true;}
      if(taken.commonRequest){if(!this.commonPreparing.start(taken))denied();return true;}
      if(taken.outboxRequest){if(!this.preparing.start(taken))denied();return true;}
      const direct = taken.direct ? bindDirect?.(taken.direct, taken.requestId, taken.event) ?? denied() : undefined;
      let event = direct?.event ?? captureEventSnapshot(taken.event, taken.origin.user, destinationsFromTrustedConfig);
      if (taken.privateBookmarks) {
        if ((event.event.kind !== 10003 && !MEMBER_LISTS.some(list => list.kind === event.event.kind)) || !this.native.publishOutbox || !this.native.failOutbox) denied();
        bookmarks = bindBookmarks?.(taken.requestId, event) ?? denied();
        if (event.event.kind !== (bookmarks.members?.kind ?? 10003)) denied();
      } else if (!direct && deniedNappletPublication(event.event.kind, event.event.content)) denied();
      if (nextPresentationId >= Number.MAX_SAFE_INTEGER) denied();
      let recommendation: string | undefined;
      let recommendationAction: 'add'|'remove'|undefined;
      let recommendationExcludedRelays: readonly string[] | undefined;
      if (bindRecommendation && taken.requestId.startsWith(LIST_PUBLICATION_PREFIX) && event.event.kind === 30267 && event.event.tags.some(tag => tag[0] === 'd' && tag[1] === 'napplets')) {
        revalidateRecommendation = bindRecommendation(event) ?? denied();
        recommendationAction = revalidateRecommendation.mutation?.action ?? 'add';
        recommendation = revalidateRecommendation.mutation?.coordinates.join('\n') ?? event.event.tags.at(-1)?.[1];
        ({event, recommendationExcludedRelays} = recommendationScope(event, revalidateRecommendation));
      }
      if (bookmarks || direct || !this.effects.publishEvent) {
        assertOutboxEventFrameFits(event.event, event.selectedPubkey);
        const plan: OutboxPublicationPlan = {requestId:taken.requestId, event,
          destinations:event.destinations.map(relay => ({relay, sources:[{kind:'explicit'}]})),
          ownSource:'skipped', requiredInboxes:[], ancillary:null};
        if (!this.native.prepareOutbox?.(taken.lease, plan)) denied();
      }
      this.entries.push({ ...(bookmarks ? {bookmarks} : {}), ...(direct ? {direct} : {}), recommendation, recommendationAction, recommendationExcludedRelays, revalidateRecommendation, requestId: taken.requestId, id: `approval_${++nextPresentationId}`, origin: captureOrigin(taken.origin), event, lease: taken.lease, controller: null });
      this.checkList(this.entries.at(-1)!);
      this.publish(); return true;
    } catch {
      bookmarks?.release();
      try { revalidateRecommendation?.release(true); } catch { /* Binding cleanup cannot skip native lease cleanup. */ }
      try { this.native.cancel(taken.lease); } catch { /* Rejecting admission must still finish the lease. */ }
      try { this.native.finish(taken.lease); } catch { /* Native cleanup failures cannot grant presentation. */ }
      return false;
    }
  }
  stopSessionSigning() { stopSigning(this.native); this.publish(); }
  focus(sessionId: string | null) {
    if (this.focusedSessionId !== sessionId) stopSigning(this.native);
    for (const entry of this.entries) if (entry.controller && entry.origin.sessionId === this.focusedSessionId && sessionId !== this.focusedSessionId) this.end(entry, true); this.focusedSessionId = sessionId; this.publish(); }
  foreground() {
    this.foregroundState.setActive(true);
    for (const entry of this.entries) if (entry.replacement?.status === 'unavailable' && !entry.controller) this.checkList(entry);
    this.publish();
  }
  resume() {
    if (this.foregroundState.active && this.focusedSessionId !== null) {
      try { this.native.resume(); this.pause.resume(); } catch { /* Native review stays unavailable. */ }
    }
    this.publish();
  }
  reject(id: string) {
    this.refresh();
    if (this.snapshot.current?.id !== id) return;
    const entry = this.entries.find(candidate => candidate.id === id)!;
    this.end(entry, true); this.publish();
  }
  dismiss(id: string) {
    this.refresh();
    const item = this.snapshot.current;
    if (!item || item.id !== id) return;
    const entry = this.entries.find(candidate => candidate.id === id)!;
    try { this.native.dismiss(entry.lease); } catch { /* Cancel below still revokes the request. */ }
    this.end(entry, true); this.pause.choose(); this.publish();
  }
  background() {
    stopSigning(this.native);
    this.foregroundState.setActive(false);
    this.preparing.cancel(()=>true);this.commonPreparing.cancel(()=>true);this.appDataPreparing.cancel(()=>true);
    this.pause.leave();
    for (const entry of this.entries) if (entry.controller !== null && !this.handoffPending(entry)) this.end(entry, true);
    this.publish();
  }
  close(sessionId: string) { if (sessionId === this.focusedSessionId) stopSigning(this.native); this.preparing.cancel(origin=>origin.sessionId===sessionId);this.commonPreparing.cancel(origin=>origin.sessionId===sessionId);this.appDataPreparing.cancel(origin=>origin.sessionId===sessionId);this.appDataPlanner?.close(sessionId); for (const entry of this.entries) if (entry.origin.sessionId === sessionId) this.end(entry, true); this.closeRisks.delete(sessionId); this.publish(); }
  revisionChanged(epoch: number) { stopSigning(this.native); this.preparing.cancel(origin=>origin.epoch!==epoch);this.commonPreparing.cancel(origin=>origin.epoch!==epoch);this.appDataPreparing.cancel(origin=>origin.epoch!==epoch); for (const entry of this.entries) if (entry.origin.epoch !== epoch) this.end(entry, true); for (const [id, value] of this.closeRisks) if (value !== epoch) this.closeRisks.delete(id); this.publish(); }
  private handoffState(entry: Entry) {
    try { return signingHandoffState(this.effects, this.native.signingSource?.(entry.lease)); } catch { return null; }
  }
  private handoffPending(entry: Entry): boolean {
    return entry.signingPending === true && !entry.publicationStarted && this.handoffState(entry) === 'pending';
  }
  private awaitForeground(entry: Entry): Promise<void> {
    if (!this.foregroundState.active && this.handoffState(entry) !== 'resumed') denied();
    return this.foregroundState.wait(entry.controller!.signal);
  }
  private authority(entry: Entry, review?: NativeReviewContext): EffectAuthority {
    const assertActive = () => {
      if (!this.foregroundState.active || (this.pause.active && this.handoffState(entry) !== 'resumed') || this.focusedSessionId !== entry.origin.sessionId || entry.controller?.signal.aborted || !this.entries.includes(entry)) denied();
      try { if (!this.native.isLive(entry.lease) || !this.native.isApproved(entry.lease)) denied(); } catch { denied(); }
      this.owner.assertActive(entry.origin,entry.common?'common':entry.outbox?'outbox':undefined);
      if(entry.appData)this.appDataPlanner!.assertCurrent(entry.appData);
    };
    return Object.freeze({ ...(review && {review}), assertActive, awaitForeground: () => this.awaitForeground(entry), signal: entry.controller!.signal, nativeSource: this.native.signingSource?.(entry.lease) });
  }
  private async publishOutbox(entry:Entry,verified:VerifiedSignedEvent,execution:EffectAuthority,session:()=>boolean):Promise<OutboxPublicationReceipt>{
    if(!entry.outbox||!this.native.publishOutbox)denied();
    session();
    const primary=captureRelayOutcomes(await this.native.publishOutbox(entry.lease,'primary',verified,entry.event.destinations,execution,entry.delivery ? true : undefined),entry.event.destinations,verified.id);execution.assertActive();
    return captureOutboxPublicationReceipt(entry.outbox,verified,primary,session());
  }
  /** True when this account's signing method reviews the request itself, so the shell sheet would only repeat it.
   * Rejects while the vault can't say. That is not a reason to show the sheet for a local key. */
  async reviewsNatively(user: string): Promise<boolean> { return await this.effects.reviewsNatively?.(user) ?? false; }
  async approve(id: string, review: ApprovalReview = {}): Promise<readonly RelayOutcome[]> {
    this.refresh();
    const item = this.snapshot.current;
    const outcomes = await this.approveCurrent(item, id, review);
    if (item && outcomes.some(row => row.status === 'accepted')) this.effects.published?.(item.event.selectedPubkey);
    return outcomes;
  }
  private async approveCurrent(item: ApprovalItem | null, id: string, review: ApprovalReview): Promise<readonly RelayOutcome[]> {
    if (!item || item.id !== id || item.replacement?.status === 'checking' || (requiresListConfirmation(item) && review.confirmedListId !== id && !review.native?.confirmation)) denied();
    const entry = this.entries.find(candidate => candidate.id === id)!;
    let response: string | null = null;
    let publicationStarted = false;
    let releaseAppData:(()=>void)|undefined;
    try {
      this.owner.assertActive(entry.origin,entry.common?'common':entry.outbox?'outbox':undefined);
      if (entry.appData || entry.common || entry.revalidateRecommendation || entry.bookmarks) {
        entry.controller = new AbortController();
        const {signal} = entry.controller;
        this.publish();
        const active = () => {
          this.owner.assertActive(entry.origin, entry.common ? 'common' : entry.outbox ? 'outbox' : undefined);
          if (!this.foregroundState.active || this.pause.active || this.focusedSessionId !== entry.origin.sessionId ||
              signal.aborted || !this.entries.includes(entry) || !this.native.isLive(entry.lease)) denied();
        };
        active();
        if (entry.appData) {
          releaseAppData = this.appDataPlanner!.retain(entry.appData);
          await this.appDataPlanner!.revalidate(entry.appData, signal, active);
        } else if (entry.common) await this.commonPlanner!.revalidate(entry.common, signal, active);
        else if (entry.bookmarks) await entry.bookmarks.revalidate(signal, active);
        else await entry.revalidateRecommendation!(signal, active);
        active();
      }
      assertSigningTime(entry.event.event.created_at);
      if (this.native.prepareSigning && !this.native.prepareSigning(entry.lease, entry.event)) denied();
      if (!this.native.mayReview(entry.lease) || !this.native.approveOnce(entry.lease)) denied();
      entry.controller = new AbortController(); this.publish();
      const execution = this.authority(entry, review.native);
      execution.assertActive();
      entry.signingPending = true;
      const signed = (entry.appData?this.appDataPlanner!.cached(entry.appData):null) ?? await this.effects.sign(entry.event, execution, entry.bookmarks ? true : entry.direct ? 'direct' : undefined);
      await execution.awaitForeground?.(); entry.signingPending = false;
      execution.assertActive();
      const verified = validateSignedEvent(entry.event, signed);
      execution.assertActive();
      if (entry.revalidateRecommendation) {
        await entry.revalidateRecommendation(execution.signal, execution.assertActive);
        execution.assertActive();
      }
      if (entry.bookmarks) {
        await entry.bookmarks.revalidate(execution.signal, execution.assertActive);
        execution.assertActive();
        publicationStarted = true; entry.publicationStarted = true;
        const outcomes = captureRelayOutcomes(
          await this.native.publishOutbox!(entry.lease, 'primary', verified, entry.event.destinations, execution, true),
          entry.event.destinations, verified.id);
        execution.assertActive();
        const ok = outcomes.every(row => row.status === 'accepted');
        const unknown = outcomes.some(row => row.status === 'unknown');
        let error = unknown ? 'publication-result-unknown' : 'publish-failed';
        let confirmed = false;
        if (ok) {
          try {
            await entry.bookmarks.confirm(verified.id, execution.signal, execution.assertActive);
            confirmed = true;
          } catch (failure) {
            execution.assertActive();
            error = failure instanceof BookmarkMutationError ? failure.message : 'publication-result-unknown';
          }
        }
        if (error === 'publication-result-unknown' && !confirmed) this.closeRisks.set(entry.origin.sessionId, entry.origin.epoch);
        response = JSON.stringify({type: BOOKMARK_PUBLISH + '.result', id: entry.requestId, ok:confirmed,
          ...(confirmed ? {event: verified, eventId: verified.id, counts: entry.bookmarks.counts} : {error})});
        return outcomes;
      }
      if(entry.appData){
        this.appDataPlanner!.signed(entry.appData,verified);
        await this.appDataPlanner!.revalidate(entry.appData,execution.signal,execution.assertActive);execution.assertActive();
        publicationStarted=true;entry.publicationStarted=true;
        let raw:readonly RelayOutcome[];
        try{if(!this.native.publishOutbox)denied();raw=await this.native.publishOutbox(entry.lease,'primary',verified,entry.event.destinations,execution,true);execution.assertActive();raw=captureRelayOutcomes(raw,entry.event.destinations,verified.id);}
        catch{execution.assertActive();raw=entry.event.destinations.map(relay=>({relay,eventId:verified.id,status:'unknown',reason:'app-data-publication-result-unavailable'}));}
        execution.assertActive();const outcomes=captureRelayOutcomes(raw,entry.event.destinations,verified.id);
        const ok=outcomes.every(row=>row.status==='accepted'),unknown=outcomes.some(row=>row.status==='unknown');
        if(unknown)this.closeRisks.set(entry.origin.sessionId,entry.origin.epoch);
        const relays:Record<string,boolean>={};
        for(const row of outcomes)if(row.status!=='unknown')relays[row.relay]=row.status==='accepted';
        response=JSON.stringify({type:entry.outbox?'outbox.publish.result':'relay.publish.result',id:entry.requestId,ok,
          relays,
          event:verified,eventId:verified.id,...(ok?{}:{error:unknown?'app-data-publication-unknown':'app-data-publish-incomplete'})});
        return outcomes;
      }
      if(entry.common){
        if(!entry.common.publication||!this.native.publishOutbox)denied();
        // Another client can edit the list while a signer has the foreground.
        if (entry.common.request.type === 'common.follow' || entry.common.request.type === 'common.unfollow') {
          await this.commonPlanner!.revalidate(entry.common, execution.signal, execution.assertActive);
          execution.assertActive();
        }
        publicationStarted=true;entry.publicationStarted=true;
        const destinations=entry.event.destinations;
        let raw:readonly RelayOutcome[];
        try{raw=await this.native.publishOutbox(entry.lease,'primary',verified,destinations,execution);}
        catch{execution.assertActive();raw=destinations.map(relay=>({relay,eventId:verified.id,status:'unknown',reason:'publication result unavailable'}));}
        const outcomes=captureRelayOutcomes(raw,destinations,verified.id);execution.assertActive();
        const accepted=outcomes.some(row=>row.status==='accepted'),unknown=outcomes.some(row=>row.status==='unknown');
        if(unknown)this.closeRisks.set(entry.origin.sessionId,entry.origin.epoch);
        response=JSON.stringify({type:`${entry.common.request.type}.result`,id:entry.requestId,ok:accepted,
          ...(accepted?{event:verified,eventId:verified.id}:{error:unknown?'publication-result-unknown':'publish-failed'})});
        return outcomes;
      }
      if(entry.outbox){
        if (entry.delivery) {
          try {entry.deliveryRecord=await entry.delivery.persist(entry.outbox,verified,execution);}
          catch {throw new DurableDeliveryError('delivery could not be saved');}
          execution.assertActive();
        }
        const session = signingForSend(this.native, entry.lease, entry.outbox);
        publicationStarted = true; entry.publicationStarted = true;
        const receipt=await this.publishOutbox(entry,verified,execution,session);execution.assertActive();
        const durable = entry.deliveryRecord;
        if (durable) await this.delivery?.recordInitial(durable,receipt.primary.outcomes);
        execution.assertActive();
        session();
        response=JSON.stringify(receipt.response);
        if (receipt.primary.outcomes.some(row => row.status === 'unknown')) this.closeRisks.set(entry.origin.sessionId, entry.origin.epoch);
        this.receipts.set(receipt.primary.outcomes,receipt);return receipt.primary.outcomes;
      }
      publicationStarted = true; entry.publicationStarted = true;
      const outcomes = this.effects.publishEvent && !entry.direct
        ? await this.effects.publishEvent(verified, entry.event.destinations, execution)
        : await (this.native.publishOutbox?.(entry.lease, 'primary', verified, entry.event.destinations, execution, true) ?? denied());
      execution.assertActive();
      const captured = captureRelayOutcomes(outcomes, entry.event.destinations, verified.id);
      if (captured.some(row => row.status === 'unknown')) this.closeRisks.set(entry.origin.sessionId, entry.origin.epoch);
      const accepted = captured.some(row => row.status === 'accepted');
      if (entry.revalidateRecommendation && !accepted && captured.every(row => row.status !== 'unknown')) entry.publicationStarted = false;
      const completedResponse = JSON.stringify({ type: (entry.direct ? DIRECT_PUBLISH : 'relay.publish') + '.result', id: entry.requestId, ok: accepted,
        ...(accepted ? { event: verified, eventId: verified.id } : { error: captured.some(row => row.status === 'unknown') ? 'publication result unknown' : 'no relay accepted the event' }) });
      execution.assertActive();
      response = completedResponse;
      return captured;
    } catch (error) {
      // Native code has already paused its own queue.
      if (error instanceof VaultError && error.code === 'REVIEW_PAUSED') this.pause.choose();
      if (entry.delivery && !publicationStarted && error instanceof DurableDeliveryError) {
        try {this.native.failOutbox?.(entry.lease,error.message);}
        catch { /* Native terminal cleanup still runs. */ }
      }
      if (entry.bookmarks && !publicationStarted && error instanceof BookmarkMutationError) {
        try { this.native.failOutbox?.(entry.lease, error.message); }
        catch { /* Native terminal cleanup still runs. */ }
      }
      if(entry.appData&&!publicationStarted){
        const code=appDataFailure(error);
        response=JSON.stringify({type:entry.outbox?'outbox.publish.result':'relay.publish.result',id:entry.requestId,ok:false,error:code});
        try{this.native.failOutbox?.(entry.lease,code);}catch{/* Reporter attempts independent cancel/finish; never grants effect authority. */}
      }
      if(entry.common&&!publicationStarted&&error instanceof CommonError)try{this.native.failCommon?.(entry.lease,error.message);}catch{/* Native denial still revokes the original request. */}
      if (publicationStarted) throw new PublicationUncertainError();
      throw error;
    } finally { this.end(entry, response === null, response); releaseAppData?.(); this.publish(); }
  }
}
