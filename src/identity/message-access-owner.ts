import type {IdentityTransition} from '../security/identity-transition.ts';
import type {IdentityListAccess} from './identity-permissions.ts';

/** Keeps message permissions in step with the open cards, the Home pins and the active account. */
export function bindMessageAccessOwner(identity: Pick<IdentityTransition, 'getSnapshot' | 'subscribe'>, access: Pick<IdentityListAccess, 'synchronize'>) {
  let detach: (() => void) | undefined;
  function synchronize() {
    const {session, phase} = identity.getSnapshot();
    const {workspace, error} = session.workspace.getSnapshot();
    // A pending confirmation retains the current session until the user accepts.
    const active = !error && (phase === 'ready' || phase === 'confirming');
    access.synchronize(active ? {epoch: session.epoch, cards: workspace.sessions, pins: workspace.pins ?? []} : null);
  }
  function observe() {
    detach?.();
    detach = identity.getSnapshot().session.workspace.subscribe(synchronize);
    synchronize();
  }
  observe();
  const unsubscribe = identity.subscribe(observe);
  return () => { unsubscribe(); detach?.(); };
}
