import type {NearbySigningStatus, SigningDisposition} from './nearby-signing.ts';
/** What a signing request is, and what the native queue, its owner and its effects must provide. */
import type {DirectReview} from '../relay/direct-publication.ts';
import type {BookmarkGuard} from '../lists/bookmark-mutation.ts';
import type {AppDataPlan} from '../app-data/app-data-plan.ts';
import type {CommonSocialPlan} from '../common/social-plan.ts';
import type {CommonSocialRequest} from '../common/common-contract.ts';
import {needsListConfirmation, type CurrentListReader, type ListReplacement} from '../lists/list-replacement.ts';
import type {NativeRegistration} from '../runtime/capability-protocol.ts';
import type {SigningHandoffReader} from './signing-handoff.ts';
import type {OutboxPublishRequest} from '../outbox/publication-contract.ts';
import type {OutboxPublicationPlan} from '../outbox/publication-plan.ts';
import type {EventSnapshot} from './event-snapshot.ts';
import type {VerifiedSignedEvent} from './signed-event.ts';
import type {NativeSigningSource} from './native-vault-contract.ts';
import type {RelayOutcome} from '../network/relay-service.ts';

export type ApprovalOrigin = Readonly<{ sessionId: string; generation: string; epoch: number; user: string; publisher: string; appId: string; version: string; instanceId: string }>;
export type NativeApprovalLease = object;
export type NativeTakenApproval = Readonly<{ lease: NativeApprovalLease; origin: ApprovalOrigin; requestId: string; event: unknown; privateBookmarks?: true; direct?: NativeRegistration; outboxRequest?:OutboxPublishRequest;outboxRegistration?:NativeRegistration; commonRequest?:CommonSocialRequest;commonRegistration?:NativeRegistration;appDataRequest?:Readonly<Record<string,unknown>>;appDataRegistration?:NativeRegistration }>;
export interface NativeApprovalLeasePort {
  nearbySigningStatus?(): NearbySigningStatus | null;
  stopNearbySigning?(): void;
  nearbySigningDisposition?(lease: NativeApprovalLease): SigningDisposition;
  take(token: string): NativeTakenApproval | null;
  prepareCommon?(lease:NativeApprovalLease,plan:CommonSocialPlan):boolean;
  completeCommonNoop?(lease:NativeApprovalLease,plan:CommonSocialPlan):boolean;
  failCommon?(lease:NativeApprovalLease,error:string):void;
  bindNeighborDestination?(registration:NativeRegistration,address:string,assertRegistered:()=>void):Promise<void|string>;
  prepareOutbox?(lease:NativeApprovalLease,plan:OutboxPublicationPlan):boolean;
  failOutbox?(lease:NativeApprovalLease,error:string):void;
  publishOutbox?(lease:NativeApprovalLease,group:'primary'|'relay-list',event:VerifiedSignedEvent,destinations:readonly string[],execution:EffectAuthority,settleAll?:true):Promise<readonly RelayOutcome[]>;
  prepareSigning?(lease: NativeApprovalLease, snapshot: EventSnapshot): boolean;
  signingSource?(lease: NativeApprovalLease): NativeSigningSource;
  isLive(lease: NativeApprovalLease): boolean;
  mayReview(lease: NativeApprovalLease): boolean;
  approveOnce(lease: NativeApprovalLease): boolean;
  isApproved(lease: NativeApprovalLease): boolean;
  cancel(lease: NativeApprovalLease): void;
  dismiss(lease: NativeApprovalLease): void;
  resume(): void;
  finish(lease: NativeApprovalLease, response?: string | null): void;
}
type NativeReviewNote = Readonly<{label: string; text: string; exact?: true}>;
/** Shown beside the native summary of the event. It can add to that summary, never replace it. */
export type NativeReviewContext = Readonly<{
  napplet: string; account: string | null; action: string;
  notes: readonly NativeReviewNote[]; details: readonly NativeReviewNote[];
  /** Native approval stays off until the user accepts this. */
  confirmation: Readonly<{title: string; detail: string; label: string}> | null;
}>;
/** How the user reviewed a request: on the shell sheet, or in the native review that `native` describes. */
export type ApprovalReview = Readonly<{confirmedListId?: string; native?: NativeReviewContext}>;
export type EffectAuthority = Readonly<{ review?: NativeReviewContext; assertActive(): void; signal: AbortSignal; nativeSource?: NativeSigningSource; awaitForeground?(): Promise<void> }>;
export interface ApprovalEffects extends SigningHandoffReader {
  sign(snapshot: EventSnapshot, execution: EffectAuthority, privateMode?: true | 'direct'): Promise<unknown>;
  publishEvent?(event: VerifiedSignedEvent, destinations: readonly string[], execution: EffectAuthority): Promise<readonly RelayOutcome[]>;
  /** True when the native review is the only one this account's signing method needs. */
  reviewsNatively?(user: string): Promise<boolean>;
  /** Reads the follow or relay list that a request would replace. */
  readonly currentLists?: CurrentListReader;
  /** At least one relay accepted an event signed by this account. */
  published?(pubkey: string): void;
}
export interface TrustedApprovalOwner { assertActive(origin: ApprovalOrigin,domain?:'outbox'|'common'): void }
/** `replacement` is present when the event replaces the whole follow or relay list. */
export type ApprovalItem = Readonly<{ replacement?: ListReplacement; durableDelivery?: true; direct?: DirectReview; bookmarks?: BookmarkGuard; conversation?:string; recommendation?: string; recommendationAction?: 'add'|'remove'; recommendationExcludedRelays?: readonly string[]; id: string; origin: ApprovalOrigin; event: EventSnapshot; outbox?:OutboxPublicationPlan;common?:CommonSocialPlan;appData?:AppDataPlan }>;
export function requiresNewFollowListConfirmation(item: ApprovalItem): boolean {
  return item.common?.request.type === 'common.follow' && item.common.basis === null;
}
/** A list change that much could be lost to needs its own confirmation besides approval. */
export function requiresListConfirmation(item: ApprovalItem): boolean {
  return requiresNewFollowListConfirmation(item) || item.replacement !== undefined && needsListConfirmation(item.replacement);
}

/** `waiting` counts the focused session only; `pending` counts every session. */
export type ApprovalSnapshot = Readonly<{ sessionSigning?: NearbySigningStatus | null; focusedSessionId: string | null; reviewPaused: boolean; current: ApprovalItem | null; pending: number; waiting: number; pendingSessionIds: readonly string[] }>;
