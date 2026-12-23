import { IdentityDeviceRequired } from './identity-device-required';
import { createOwnerBootstrap, IdentityRestartRequired } from './owner-bootstrap';
import { VaultError } from './identity-vault-model';
import { claimIdentityOwner } from './native-identity-owner';
import type { IdentityRecovery, IdentitySetup } from './native-identity-vault';
import type { TrustedIdentityOwner } from './trusted-identity-owner';

type IdentityState = Readonly<
  | { status: 'opening' }
  | { status: 'choose'; setup: IdentitySetup }
  | { status: 'ready'; owner: TrustedIdentityOwner }
  | { status: 'recovery-required'; code?: string; restore?: IdentityRecovery['restore'] }
  | { status: 'read-unavailable' | 'restart-required' | 'device-required' | 'workspace-required' }
>;
const listeners = new Set<() => void>();
let state: IdentityState = Object.freeze({ status: 'opening' });
const startOwner = createOwnerBootstrap(claimIdentityOwner, async () => {
  const { initializeNativeRandom } = await import('./crypto-bootstrap');
  initializeNativeRandom();
  const { openTrustedIdentityOwner, WorkspaceStartupError } = await import('./trusted-identity-owner');
  try { return await openTrustedIdentityOwner(() => new Promise<void>(resolve => {
    retryRead = resolve;
    publish({ status: 'read-unavailable' });
  }), setup => { choosing = true; publish({ status: 'choose', setup }); },
  recovery => { choosing = true; publish({ status: 'recovery-required', ...recovery }); }); } catch (error) {
    if (error instanceof WorkspaceStartupError) throw new WorkspaceEntryError();
    throw error;
  }
});
class WorkspaceEntryError extends Error {}
let observed = false;
let choosing = false;
let retryRead: (() => void) | undefined;

export function retryIdentityRead(): void {
  if (!retryRead) return;
  const resume = retryRead;
  retryRead = undefined;
  publish({ status: 'opening' });
  resume();
}

function publish(next: IdentityState) {
  state = Object.freeze(next);
  for (const listener of listeners) listener();
}
export const getIdentityState = (): IdentityState => state;
export function subscribeIdentity(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
export function startIdentity(): void {
  if (observed) return;
  observed = true;
  void startOwner().then(owner => {
    publish({ status: 'ready', owner });
  }).catch(error => {
    if (error instanceof WorkspaceEntryError) publish({ status: 'workspace-required' });
    else if (error instanceof IdentityDeviceRequired) publish({ status: 'device-required' });
    // A first run or a restore that could not save. Reopening shows what was stored, if anything.
    else if (choosing || error instanceof IdentityRestartRequired) publish({ status: 'restart-required' });
    else publish({ status: 'recovery-required', ...(error instanceof VaultError && { code: error.code }) });
  });
}
