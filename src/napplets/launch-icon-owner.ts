import type { IdentityTransition } from '../security/identity-transition.ts';
import type { LaunchReviewMedia } from './launch-review-media.ts';

/** The installed pins are authoritative. A proposed revision cannot replace their artwork. */
export function bindLaunchIconOwner(identity: Pick<IdentityTransition, 'getSnapshot' | 'subscribe'>, media: LaunchReviewMedia) {
  let detach: (() => void) | undefined;
  function synchronize() {
    const {session, phase} = identity.getSnapshot();
    const {workspace, error} = session.workspace.getSnapshot();
    if (error || (phase !== 'ready' && phase !== 'confirming')) {
      media.setIconOwner?.(null);
      return;
    }
    const icons = (workspace.pins ?? []).flatMap(pin => pin.source === 'published' && pin.icon ? [pin.icon] : []);
    const accounts = session.vault.identities.filter(identity => identity.status === 'active').map(identity => identity.pubkey);
    media.setIconOwner?.({user:session.vault.selectedPubkey, epoch:session.epoch, icons, accounts});
  }
  function observe() {
    detach?.();
    detach = identity.getSnapshot().session.workspace.subscribe(synchronize);
    synchronize();
  }
  observe();
  const unsubscribe = identity.subscribe(observe);
  return () => {
    unsubscribe();
    detach?.();
    void media.closeIcons?.();
  };
}
