import type {RoutingNativePort} from '../routing/routing-port.ts';
import type {IdentityTransition} from '../security/identity-transition.ts';
import {ShellStorageError, type RequestOptions, type TrustedUser} from '../storage/ports.ts';

/** A Settings action ends with its identity, its cancellation, or any native foreground change. */
export function captureSettingsOwner(identity: Pick<IdentityTransition, 'sessionAuthority'>, native: Pick<RoutingNativePort, 'state'>,
  options?: RequestOptions): TrustedUser {
  const authority = identity.sessionAuthority(), {revision} = native.state();
  const owner = Object.freeze({user: authority.user, assertActive() {
    authority.assertActive();
    const current = native.state();
    if (options?.signal?.aborted || !current.available || !current.foreground || current.user !== authority.user ||
        current.epoch !== authority.epoch || current.revision !== revision) throw new ShellStorageError('REVOKED');
  }});
  owner.assertActive();
  return owner;
}
