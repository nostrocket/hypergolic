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
export type EffectAuthority = Readonly<{ assertActive(): void; signal: AbortSignal; nativeSource?: NativeSigningSource; awaitForeground?(): Promise<void> }>;
export interface ApprovalEffects extends SigningHandoffReader {
  sign(snapshot: EventSnapshot, execution: EffectAuthority, privateMode?: true | 'direct'): Promise<unknown>;
  publishEvent?(event: VerifiedSignedEvent, destinations: readonly string[], execution: EffectAuthority): Promise<readonly RelayOutcome[]>;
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
export type ApprovalSnapshot = Readonly<{ focusedSessionId: string | null; reviewPaused: boolean; current: ApprovalItem | null; pending: number; waiting: number; pendingSessionIds: readonly string[] }>;
