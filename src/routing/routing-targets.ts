import {reviewAnswer} from '../napplets/saved-data-offer.ts';
import {isDiscoveryEntry} from '../napplets/discovery-entry.ts';
import { recordIntentFocus } from '../shell/intent-navigation.ts';
import type { IdentityTransition } from '../security/identity-transition.ts';
import type { RuntimeOwner } from '../runtime/runtime-owner.ts';
import { conflictsWithPublishedRevision, focusNapplet, openNapplet, samePublishedPin } from '../shell/workspace.ts';
import { ShellStorageError } from '../storage/ports.ts';
import type { RoutingTargetPort } from './routing-broker.ts';
import type { RoutingNativePort } from './routing-port.ts';
import type { RoutingReviewService } from './routing-review.ts';
/** Uses the ordinary pinned published-session path; navigation never manufactures a guest endpoint. */
export function createRoutingTargets(identity: Pick<IdentityTransition, 'getSnapshot'>, runtime: () => RuntimeOwner | null,
  reviews: RoutingReviewService, native: RoutingNativePort): RoutingTargetPort {
  const targets: RoutingTargetPort = {
    discover(origin) {
      const state = identity.getSnapshot(), owner = runtime();
      if (!owner || state.phase !== 'ready' || state.session.epoch !== origin.epoch ||
          state.session.vault.selectedPubkey !== origin.user) return;
      const controller = state.session.workspace, {workspace, error} = controller.getSnapshot();
      if (error !== null || workspace.home || workspace.overview || workspace.focusedId !== origin.sessionId) return;
      const existing = workspace.sessions.find(session => isDiscoveryEntry(session));
      if (!existing && workspace.sessions.length >= 64) return;
      const next = existing ? focusNapplet(workspace, existing.id) : openNapplet(workspace, owner.descriptor('napplet-discovery', 1));
      if (next.focusedId && controller.admitView(next.focusedId)) {
        controller.change(recordIntentFocus(workspace, next, origin.sessionId, next.focusedId));
      }
    },
    capture() {
      const store = identity.getSnapshot().session.workspace;
      const {sessions} = store.getSnapshot().workspace;
      return handler => {
        const current = store.getSnapshot().workspace;
        if (sessions.some(session => session.source === 'published' && session.publisher === handler.publisher &&
            session.appId === handler.appId && !current.sessions.some(item => samePublishedPin(session, item)))) {
          throw new ShellStorageError('REVOKED');
        }
      };
    },
    async activate(handler, request, signal, active, origin, revision, recheck) {
      active();
      const state = identity.getSnapshot();
      if (state.phase !== 'ready' || state.session.vault.selectedPubkey !== origin.user || state.session.epoch !== origin.epoch || signal.aborted) throw new ShellStorageError('REVOKED');
      const controller = state.session.workspace, before = controller.getSnapshot();
      if (before.error !== null) throw new ShellStorageError('REVOKED');
      const forceNew = request.behavior?.newWindow === true || request.behavior?.reuse === false;
      const requiresReady = request.behavior?.focus === false && handler.manifest.format === 'nip-5d';
      const mounted = runtime();
      if (conflictsWithPublishedRevision(before.workspace, handler)) return null;
      const matches = forceNew ? [] : before.workspace.sessions.filter(session =>
        session.source === 'published' && session.publisher === handler.publisher && session.appId === handler.appId &&
        session.version === handler.version && session.eventId === handler.eventId);
      const existing = matches.find(session => mounted?.publishedReadyGeneration(session)) ?? (requiresReady ? undefined : matches[0]);
      if (requiresReady && !existing) return null;
      if (existing) {
        if (request.behavior?.focus !== false) {
          if (!controller.admitView(existing.id)) throw new ShellStorageError('QUOTA_EXCEEDED');
          const current = controller.getSnapshot().workspace;
          controller.change(recordIntentFocus(current, focusNapplet(current, existing.id), origin.sessionId, existing.id));
        }
        await controller.flush(); active();
        const after = controller.getSnapshot();
        if (after.error !== null || !after.workspace.sessions.some(item => samePublishedPin(existing, item))) throw new ShellStorageError('REVOKED');
        return existing.id;
      }
      if (before.workspace.sessions.length >= 64) throw new ShellStorageError('QUOTA_EXCEEDED');
      const owner = runtime(); if (!owner) throw new ShellStorageError('REVOKED');
      const descriptor = await owner.prepareInstalled(handler, signal, async consent => {
        active();
        const decision = await reviews.ask(Object.freeze({ kind: 'permissions', origin, consent }), active, () => native.mayReview(origin.generation, revision));
        if (decision.allow) await recheck?.();
        active(); return reviewAnswer(decision.allow, decision.ownData);
      });
      try {
        await recheck?.();
        active();
        const previous = controller.getSnapshot().workspace;
        if (conflictsWithPublishedRevision(previous, descriptor) || previous.sessions.length >= 64 ||
            descriptor.publisher !== handler.publisher || descriptor.appId !== handler.appId ||
            descriptor.eventId !== handler.eventId || descriptor.version !== handler.version) throw new ShellStorageError('REVOKED');
        if (request.behavior?.focus !== false && !controller.admitView(descriptor.id)) throw new ShellStorageError('QUOTA_EXCEEDED');
        const opened = openNapplet(previous, descriptor);
        controller.change(request.behavior?.focus === false ? { ...previous, sessions: opened.sessions }
          : recordIntentFocus(previous, opened, origin.sessionId, descriptor.id));
        await controller.flush(); active();
        if (controller.getSnapshot().error !== null || !controller.getSnapshot().workspace.sessions.some(session => samePublishedPin(session, descriptor))) throw new ShellStorageError('REVOKED');
        return descriptor.id;
      } catch (error) { owner.discardPublished(descriptor.id); throw error; }
    },
  };
  return Object.freeze(targets);
}
