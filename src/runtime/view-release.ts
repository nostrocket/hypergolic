import type {NappletDescriptor, Workspace} from '../shell/workspace.ts';
import type {RuntimeServices} from './capability-services.ts';
import type {PublishedRuntimeBinding, RuntimeNativePort, RuntimeOwner} from './runtime-owner.ts';

export type SuspendedCard = Readonly<{session: NappletDescriptor; user: string; epoch: number; id: string; editing?: boolean}>;
type Owner = Readonly<{
  native: RuntimeNativePort;
  services: Pick<RuntimeServices, 'approvals' | 'uploads' | 'cvm'>;
  /** Throws unless this exact card is still in the workspace. */
  exactSession(session: NappletDescriptor): unknown;
  workspace(): Workspace;
  account(): Readonly<{user: string; epoch: number}>;
  running: ReadonlyMap<string, PublishedRuntimeBinding>;
  prepared: ReadonlyMap<string, unknown>;
  suspended: Map<string, SuspendedCard>;
}>;

/** Decides whether a background card can lose its view, and gives up its authority when it does. */
export function createViewRelease({native, services, exactSession, workspace, account, running, prepared, suspended}: Owner) {
  const {approvals, uploads, cvm} = services;
  /** The card is on screen, or the app still owes it a review, an upload or an answer. */
  const inUse = (session: NappletDescriptor): boolean => {
    const {focusedId, home, overview} = workspace();
    return Boolean((focusedId === session.id && !home && !overview) ||
      approvals?.service.hasCloseRisk(session.id) || uploads?.hasCloseRisk(session.id) ||
      uploads?.recovery?.hasUnresolvedOutcome(session.publisher, session.appId) ||
      cvm?.getSnapshot().pendingSessionIds.includes(session.id));
  };
  // Once native fences this generation, the stage must retire its WebView even if teardown reports an error.
  const retire = (binding: PublishedRuntimeBinding | undefined) => {
    try { binding?.revoke(); } catch { /* Native view destruction releases its remaining resources. */ }
  };
  // Bundled napplets have no published pin to compare.
  const open = (session: NappletDescriptor): boolean => session.source === 'published' ? Boolean(exactSession(session)) :
    workspace().sessions.some(card => card.id === session.id && card.source === 'bundled');
  const idle: RuntimeOwner['idle'] = (session, answer, release) => {
    try {
      if (!open(session) || inUse(session)) return null;
      const binding = running.get(session.id);
      if (session.source === 'published' && !binding) return prepared.has(session.id) ? null : 'empty';
      // A guest with checkpoint support is released only by its checkpoint. Without one, its work is not saved.
      if (!answer || binding?.checkpoint || (binding && binding.readyGeneration() !== answer.generation)) return null;
      if (!native.checkpointAvailable?.(answer.generation, answer.id, release)) return null;
      if (release) retire(binding);
      return 'answered';
    } catch { return null; }
  };
  const suspend = (session: NappletDescriptor, consume: boolean): boolean => {
    try {
      exactSession(session);
      const binding = running.get(session.id), checkpoint = binding?.checkpoint?.saved();
      if (!binding || !checkpoint || binding.readyGeneration() !== checkpoint.generation || inUse(session)) return false;
      const {user, epoch} = account();
      if (!native.checkpointAvailable?.(checkpoint.generation, checkpoint.id, consume)) return false;
      if (consume) {
        suspended.set(session.id, {session, user, epoch, ...checkpoint});
        retire(binding);
      }
      return true;
    } catch { return false; }
  };
  return {
    idle,
    canSuspend: (session: NappletDescriptor) => suspend(session, false),
    trySuspend: (session: NappletDescriptor) => suspend(session, true),
  };
}
