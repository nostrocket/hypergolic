import {hasReviewedDataFingerprint} from '../runtime/reviewed-data-access.ts';
import {AppState} from 'react-native';
import {randomUUID} from 'expo-crypto';
import type {createShellUserIdentity} from '../identity/shell-user';
import type {IdentityTransition} from '../security/identity-transition';
import type {ShellDatabase} from '../storage/database';
import type {SQLiteModule} from '../storage/ports';
import {createDurableDelivery} from './durable-delivery';
import {openDeliveryStore} from './delivery-store';
import {loadNativeRedelivery} from './native-delivery';

export async function openOwnerDelivery(sqlite: SQLiteModule, platform: 'android' | 'ios',
  database: ShellDatabase, transition: IdentityTransition, shellUser: ReturnType<typeof createShellUserIdentity>) {
  const send = loadNativeRedelivery();
  if (!send) return null;
  const store = await openDeliveryStore(sqlite,platform);
  const delivery = createDurableDelivery(store, {
    current() {
      const {phase,session} = transition.getSnapshot();
      const {vault,epoch} = session;
      const user = vault.selectedPubkey;
      if (phase !== 'ready' || shellUser.publicKey(user,epoch) !== user) return null;
      return {user,epoch,vaultId:vault.vaultId,vaultRevision:vault.revision,assertActive() {
        const current = transition.getSnapshot();
        if (current.phase !== 'ready' || current.session !== session || shellUser.publicKey(user,epoch) !== user) throw Error('delivery owner changed');
      }};
    },
    async grant(owner,account,active) {
      account.assertActive();
      if (owner.user !== account.user) return null;
      const binding = database.bindApp({...owner,assertActive:active});
      try {
        const version = await binding.port.selectedVersion();
        const grant = await binding.port.readAccessGrant();
        active();
        return (version === null || version === owner.version) && grant?.domains.includes('outbox') && hasReviewedDataFingerprint(grant.supportReview, 'outbox') ? {grantRevision:grant.revision} : null;
      } finally {binding.revoke();}
    },
  }, send, randomUUID);
  const release = transition.subscribe(delivery.accountChanged);
  const releaseAuthority = database.observeAppAuthority?.(delivery.grantChanging);
  const foreground = AppState.addEventListener('change', value => delivery.setForeground(value === 'active'));
  delivery.setForeground(AppState.currentState === 'active');
  return Object.freeze({...delivery, eraseUser: store.eraseUser, async close() {
    release(); releaseAuthority?.(); foreground.remove(); await delivery.close();
  }});
}
