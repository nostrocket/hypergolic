import { ReviewBusyError, type ReviewSlot } from '../shell/review-slot.ts';
import type { NappletDescriptor } from '../shell/workspace.ts';
import type { VerifiedLaunchMetadata } from '../napplets/verified-launch-metadata.ts';
import type { NappletConsentReview } from '../napplets/first-open-consent.ts';
import type { NativeRegistration } from '../runtime/capability-protocol.ts';
import type { IntentRequest } from './routing-contract.ts';
import type { CatalogHandler } from './routing-catalog.ts';
export type RoutingReviewRequest = Readonly<{ kind: 'intent'; origin: NativeRegistration; request: IntentRequest; candidates: readonly CatalogHandler[]; selected: CatalogHandler | null; newInstance: boolean }>
  | Readonly<{ kind: 'topic'; origin: NativeRegistration; topic: string }>
  | Readonly<{ kind: 'channel'; origin: NativeRegistration; peer: NativeRegistration }>
  | Readonly<{ kind: 'permissions'; origin: NativeRegistration; consent: NappletConsentReview }>
  | Readonly<{ kind: 'published-open'; origin: NativeRegistration; source: NappletDescriptor; changesAccess: boolean; legacyReadOnlyAvailable?: true;
      target: Readonly<{ publisher: string; appId: string; eventId: string; version: string; metadata: VerifiedLaunchMetadata;
        requiredDomains: readonly string[]; optionalDomains: readonly string[];
        unsupportedDomains: readonly string[]; unsupportedOptionalDomains: readonly string[] }> }>;
export type RoutingDecision = Readonly<{ allow: boolean; selected?: CatalogHandler; remember?: boolean; legacyReadOnly?: true }>;
export type RoutingReviewItem = Readonly<{ id: string; request: RoutingReviewRequest }>;
type Pending = RoutingReviewItem & { active(): void; mayReview(): boolean; resolve(value: RoutingDecision): void; reject(error: ReviewBusyError): void };
const denied: RoutingDecision = Object.freeze({ allow: false });
/** Presentation only. Each answer is checked against its exact still-live native request. */
export class RoutingReviewService {
  private linkNotice: Readonly<{origin: NativeRegistration; message: string}> | null = null;
  getLinkNotice = () => this.linkNotice;
  setLinkNotice(origin: NativeRegistration, message: string | null): void {
    const previous = this.linkNotice;
    if (message === null && previous?.origin.generation !== origin.generation) return;
    if (previous?.origin.generation === origin.generation && previous.message === message) return;
    this.linkNotice = message === null ? null : {origin, message};
    this.notifyListeners();
  }
  private notifyListeners() {
    for (const listener of this.listeners) try { listener(); } catch { /* Presentation is advisory. */ }
  }
  private pending: Pending[] = [];
  private counter = 0;
  private listeners = new Set<() => void>();
  private snapshot: RoutingReviewItem | null = null;
  private readonly slot?: ReviewSlot;
  constructor(slot?: ReviewSlot) { this.slot = slot; }
  assertAvailable(mayReview: () => boolean = () => true): void {
    if (!this.slot || !mayReview()) return;
    this.slot.refresh();
    if (this.slot.getSnapshot()) throw new ReviewBusyError();
  }
  subscribe = (listener: () => void): (() => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  getSnapshot = (): RoutingReviewItem | null => this.snapshot;
  private publish() {
    let item = this.pending.find(entry => { try { entry.active(); return entry.mayReview(); } catch { return false; } });
    if (this.snapshot && this.snapshot.id !== item?.id) this.slot?.releaseRouting(this.snapshot.id);
    if (item && this.slot && !this.slot.reserveRouting({id: item.id, origin: item.request.origin})) {
      this.end(item, new ReviewBusyError()); item = undefined;
    }
    if (item?.id === this.snapshot?.id) return;
    this.snapshot = item ? Object.freeze({ id: item.id, request: item.request }) : null;
    this.notifyListeners();
  }
  refresh() {
    for (const entry of this.pending) {
      try { entry.active(); } catch { this.end(entry, denied); }
    }
    this.publish();
  }
  private end(entry: Pending, decision: RoutingDecision | ReviewBusyError) {
    this.pending = this.pending.filter(value => value !== entry);
    this.slot?.releaseRouting(entry.id);
    if (decision instanceof ReviewBusyError) entry.reject(decision); else entry.resolve(decision);
  }
  async ask(request: RoutingReviewRequest, active: () => void, mayReview: () => boolean): Promise<RoutingDecision> {
    this.refresh();
    try { active(); } catch { return denied; }
    this.assertAvailable(mayReview);
    if (this.pending.length >= 8 || this.pending.filter(entry => entry.request.origin.generation === request.origin.generation).length >= 4 || this.counter >= Number.MAX_SAFE_INTEGER) return denied;
    return new Promise((resolve, reject) => {
      this.pending.push({ id: 'routing-review-' + ++this.counter, request, active, mayReview, resolve, reject }); this.publish();
    });
  }
  decide(id: string, decision: RoutingDecision): void {
    this.refresh();
    const entry = this.pending.find(value => value.id === id);
    if (!entry || this.snapshot?.id !== id || (this.slot && !this.slot.owns('routing', id))) return;
    try {
      entry.active(); if (!entry.mayReview()) throw new Error('Review unavailable');
      if (decision.allow && entry.request.kind === 'intent') {
        const selected = decision.selected ?? entry.request.selected;
        if (!selected || !entry.request.candidates.includes(selected) || (entry.request.selected !== null && entry.request.selected !== selected)) throw new Error('Handler unavailable');
        this.end(entry, Object.freeze({ allow: true, selected, remember: decision.remember === true }));
      } else {
        if (decision.legacyReadOnly && (entry.request.kind !== 'published-open' || entry.request.legacyReadOnlyAvailable !== true)) throw new Error('Legacy mode unavailable');
        this.end(entry, Object.freeze({allow: decision.allow === true,
          ...(decision.allow && decision.legacyReadOnly === true ? {legacyReadOnly: true as const} : {})}));
      }
    } catch { this.end(entry, denied); }
    this.publish();
  }
  cancelAll() {
    if (this.linkNotice) this.setLinkNotice(this.linkNotice.origin, null);
    for (const entry of this.pending) this.end(entry, denied);
    this.publish();
  }
  cancelTopic(generation: string, topic: string) {
    for (const entry of this.pending) {
      const request = entry.request;
      if (request.kind === 'topic' && request.origin.generation === generation && request.topic === topic) this.end(entry, denied);
    }
    this.publish();
  }
  close(generation: string) {
    if (this.linkNotice?.origin.generation === generation) this.setLinkNotice(this.linkNotice.origin, null);
    for (const entry of this.pending) {
      if (entry.request.origin.generation === generation || (entry.request.kind === 'channel' && entry.request.peer.generation === generation)) this.end(entry, denied);
    }
    this.publish();
  }
}
