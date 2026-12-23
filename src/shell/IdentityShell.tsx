import {NeighborReview} from './NeighborReview';
import {Configuration} from './Configuration';
import {Notifications, NotificationReview} from './Notifications';
import {RoutingReview} from './RoutingReview';
import {IdentityListReview} from './IdentityListReview';
import { useEffect, useSyncExternalStore } from 'react';
import { OwnerContext } from './IdentityOwnerContext';
import { AppState } from 'react-native';
import { RecoveryScreen } from './RecoveryScreen';
import type { TrustedIdentityOwner } from '../security/trusted-identity-owner';
import { IdentitySettings } from './IdentitySettings';
import { WorkspaceEntry } from './WorkspaceEntry';
import { RuntimeContext } from '../runtime/RuntimeContext';

const noAvatar = () => null;
// Fixture owners without an avatar store provide an inert subscription.
const noAvatarSubscription = () => () => undefined;
export function IdentityShell({ owner }: { owner: TrustedIdentityOwner }) {
  const { transition, formatNpub } = owner;
  const state = useSyncExternalStore(transition.subscribe, transition.getSnapshot);
  const keyLabel = useSyncExternalStore(owner.keyNames?.subscribe ?? noAvatarSubscription,
    () => owner.keyNames?.selected(state.session.vault));
  const avatar = useSyncExternalStore(owner.profileAvatar?.subscribe ?? noAvatarSubscription, owner.profileAvatar?.getSnapshot ?? noAvatar);
  useEffect(() => {
    owner.profileAvatar?.setForeground(AppState.currentState === 'active');
    const subscription = AppState.addEventListener('change', next => {
      owner.profileAvatar?.setForeground(next === 'active');
      const pending = transition.getSnapshot().pending;
      if (next !== 'active' && pending && !owner.actions?.staysOpen()) transition.cancel(pending);
    });
    return () => {subscription.remove(); owner.profileAvatar?.setForeground(false);};
  }, [transition, owner.actions, owner.profileAvatar]);
  useEffect(() => () => owner.runtime?.revokeAllPublished(), [owner.runtime, state.session.epoch]);
  const person = state.phase === 'ready' && avatar?.user === state.session.vault.selectedPubkey && avatar.epoch === state.session.epoch ? avatar : undefined;
  if (state.phase === 'recovery') return <RecoveryScreen heading="Your identity needs attention"
    detail="The identity change could not be confirmed. Restart Hypergolic to reopen your saved identity and workspace." />;
  return <OwnerContext value={owner}><RuntimeContext value={owner.runtime ?? null}>
    <WorkspaceEntry key={state.session.epoch} identity={{ npub: formatNpub(state.session.vault.selectedPubkey), keyLabel, displayName: person?.displayName, savedName: person?.savedName, avatar: person?.avatar, avatarKey: person?.avatar?.cacheKey }}
      controller={state.session.workspace} approvals={owner.approvals} uploads={owner.uploads} cvm={owner.cvm} reviewSlot={owner.reviewSlot} epoch={state.session.epoch} blocked={state.phase === 'switching' || state.phase === 'deleting'} settingsComponent={IdentitySettings}
      footer={owner.notify && <Notifications service={owner.notify} blocked={state.phase !== 'ready'} />} />
    {owner.config && <Configuration service={owner.config} blocked={state.phase !== 'ready'} />}
    <NeighborReview slot={owner.reviewSlot} workspace={state.session.workspace} blocked={state.phase !== 'ready'} />
    <RoutingReview service={owner.routing?.reviews ?? null} reviewSlot={owner.reviewSlot} blocked={state.phase !== 'ready'} />
    {owner.notify && <NotificationReview service={owner.notify} slot={owner.reviewSlot} blocked={state.phase !== 'ready'}/>}
    <IdentityListReview slot={owner.reviewSlot} service={owner.listAccess ?? null} blocked={state.phase !== 'ready'} />
  </RuntimeContext></OwnerContext>;
}
