import {boundedPublishedTitle} from '../napplets/published-identity.ts';
import type {VaultSnapshot} from '../security/identity-vault-model.ts';
import {identityRecord, sortIdentityRecords} from './vault-records.ts';

type Storage = {
  getItemAsync(key: string): Promise<string | null>;
  setItemAsync(key: string, value: string): Promise<void>;
  removeItemAsync(key: string): Promise<boolean>;
  getAllKeysAsync(): Promise<string[]>;
};

export function createLocalKeyNames(storage: Storage) {
  const names = new Map<string, string>();
  const listeners = new Set<() => void>();
  const notify = () => { for (const listener of listeners) listener(); };
  let tail = Promise.resolve();
  function serialize(operation: () => Promise<void>) {
    const result = tail.then(operation);
    tail = result.catch(() => undefined);
    return result;
  }
  function nameOf(vault: VaultSnapshot, pubkey: string) {
    const identity = vault.identities.find(item => item.pubkey === pubkey);
    return identity && names.get(identityRecord(vault, identity));
  }
  return {
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    name: nameOf,
    selected: (vault: VaultSnapshot) => nameOf(vault, vault.selectedPubkey),
    reconcile(vault: VaultSnapshot, restored = false) {
      return serialize(async () => {
        const {moves, stale, kept} = sortIdentityRecords(await storage.getAllKeysAsync(), vault, restored);
        await Promise.all(moves.map(async ([from, to]) => {
          const value = await storage.getItemAsync(from);
          if (value !== null) await storage.setItemAsync(to, value);
          await storage.removeItemAsync(from);
        }));
        await Promise.all(stale.map(key => storage.removeItemAsync(key)));
        const entries = await Promise.all(kept.map(async key => {
          const value = await storage.getItemAsync(key);
          return value ? [key, boundedPublishedTitle(value)] as const : null;
        }));
        names.clear();
        for (const entry of entries) if (entry) names.set(...entry);
        notify();
      });
    },
    save(vault: VaultSnapshot, input: string, assertCurrent: () => void) {
      return serialize(async () => {
        assertCurrent();
        const identity = vault.identities.find(item => item.pubkey === vault.selectedPubkey && item.status === 'active');
        if (!identity) throw Error('Identity unavailable');
        const key = identityRecord(vault, identity), value = boundedPublishedTitle(input);
        if (value) { await storage.setItemAsync(key, value); names.set(key, value); }
        else { await storage.removeItemAsync(key); names.delete(key); }
        notify();
      });
    },
  };
}
export type LocalKeyNames = ReturnType<typeof createLocalKeyNames>;
