import { boundedPublishedTitle } from '../napplets/published-identity.ts';
import type { NappletCoordinate } from '../napplets/resolve-link.ts';
import { compactPublisher } from '../security/public-identity.ts';
import type { NativeRegistration } from '../runtime/capability-protocol.ts';

export type LinkNoticeAction = Readonly<{label: string; perform(): void}>;

type LinkNotice = Readonly<{
  origin: NativeRegistration;
  message: string;
  review?: () => void;
  action?: LinkNoticeAction;
  dismiss: () => void;
}>;

function callerKey(origin: NativeRegistration) {
  return JSON.stringify([origin.fixture, origin.publisher, origin.appId]);
}

/** Local shell presentation. A declined caller stays quiet across renderer replacements in this account session. */
export class LinkOpenFeedback {
  private scope: {user: string; epoch: number; callers: Set<string>} | null = null;
  private notice: LinkNotice | null = null;
  private listeners = new Set<() => void>();
  getSnapshot = () => this.notice;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
  private publish(notice: LinkNotice | null) {
    this.notice = notice;
    for (const listener of this.listeners) try { listener(); } catch { /* Presentation cannot grant authority. */ }
  }
  pause(origin: NativeRegistration) {
    if (this.scope?.user !== origin.user || this.scope.epoch !== origin.epoch) {
      this.scope = {user: origin.user, epoch: origin.epoch, callers: new Set()};
    }
    this.scope.callers.add(callerKey(origin));
  }
  isPaused(origin: NativeRegistration): boolean {
    return this.scope?.user === origin.user && this.scope.epoch === origin.epoch && this.scope.callers.has(callerKey(origin));
  }
  close(generation?: string) {
    if (generation === undefined || this.notice?.origin.generation === generation) this.notice?.dismiss();
  }
  show(origin: NativeRegistration, message: string | null, action?: LinkNoticeAction) {
    if (this.notice?.review) return;
    if (message === null) { this.close(origin.generation); return; }
    if (!action && this.notice?.origin.generation === origin.generation && this.notice.message === message) return;
    const notice: LinkNotice = {
      origin, message, dismiss: () => { if (this.notice === notice) this.publish(null); },
      ...(action ? {action: {label: action.label, perform: () => {
        if (this.notice !== notice) return;
        this.publish(null);
        action.perform();
      }}} : {}),
    };
    this.publish(notice);
  }
  /** Only the action on this exact notice releases its waiting request. It authorizes lookup, never opening. */
  waitForReview(origin: NativeRegistration, destination: NappletCoordinate, signal: AbortSignal): Promise<boolean> {
    if (signal.aborted || this.notice?.review) return Promise.resolve(false);
    return new Promise(resolve => {
      const finish = (review: boolean) => {
        if (this.notice !== notice) return;
        signal.removeEventListener('abort', notice.dismiss);
        this.publish(null);
        resolve(review);
      };
      const notice: LinkNotice = {
        origin, message: `Open prompts paused. Review ${boundedPublishedTitle(destination.identifier) || 'Napplet'} · ${compactPublisher(destination.pubkey)}`,
        review: () => finish(true), dismiss: () => finish(false),
      };
      signal.addEventListener('abort', notice.dismiss, {once: true});
      this.publish(notice);
    });
  }
}
