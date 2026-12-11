import type {NostrEvent} from 'nostr-tools/pure';
import type {IdentityPermissionPort} from '../identity/identity-service.ts';
import type {NativeRegistration} from '../runtime/capability-protocol.ts';
import {directPlaintext, directRecipient, directScheme} from './direct-contract.ts';

type Decrypt = {
  supported(user: string): Promise<boolean>;
  decrypt(user: string, event: NostrEvent, active: () => void): Promise<string>;
};

export function createDirectReceiver(crypto: Decrypt, permissions: IdentityPermissionPort | undefined) {
  return async (owner: NativeRegistration, signal: AbortSignal, assertActive: () => void, revoke: () => void) => {
    const live = () => {
      if (signal.aborted) throw Error('direct-message subscription closed');
      assertActive();
    };
    live();
    if (owner.fixture !== 'published' || !owner.domains.includes('relay') || !permissions || !await crypto.supported(owner.user)) {
      throw Error('selected signer cannot decrypt');
    }
    live();
    const check = await permissions.authorize(owner, signal, live, revoke, 'relay-direct');
    const active = () => { live(); check(); };
    active();
    return Object.freeze({active, async open(event: NostrEvent) {
      active();
      try {
        const recipient = directRecipient(event);
        if (recipient !== owner.user) return null;
        directScheme(event.content);
        const plaintext = directPlaintext(await crypto.decrypt(owner.user, event, active));
        active();
        return Object.freeze({recipient, plaintext});
      } catch {
        active();
        return null;
      }
    }});
  };
}
