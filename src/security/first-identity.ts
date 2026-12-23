import type { VaultSnapshot } from './identity-vault-model.ts';
import { nativeError, recoverable } from './native-vault-wire.ts';

export async function commitPrepared<T>(prepared: Promise<T | null>, commit: (candidate: T) => Promise<VaultSnapshot>): Promise<boolean> {
  const candidate = await prepared;
  if (!candidate) return false;
  await commit(candidate);
  return true;
}

/** Settles once an identity is stored, or once storage fails in a way only a restart can check. */
export function untilStored(offer: (optional: (choice: () => Promise<boolean>) => () => Promise<boolean>,
  attempt: (choice: () => Promise<boolean>) => () => Promise<boolean>) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const attempt = (choice: () => Promise<boolean>) => async () => {
      let stored: boolean;
      try { stored = await choice(); }
      catch (error) {
        const failure = nativeError(error);
        if (!recoverable.has(failure.code)) reject(failure);
        throw failure;
      }
      if (stored) resolve();
      return stored;
    };
    // Leaving the app or declining the native confirmation is a change of mind, not a failure.
    const optional = (choice: () => Promise<boolean>) => attempt(async () => {
      try { return await choice(); }
      catch (error) {
        if (nativeError(error).code === 'AUTHORIZATION_DENIED') return false;
        throw error;
      }
    });
    offer(optional, attempt);
  });
}
