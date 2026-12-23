import {boundedPublishedTitle} from '../napplets/published-identity.ts';
import type {Identity, VaultSnapshot} from '../security/identity-vault-model.ts';

type Storage = {
  getItemAsync(key: string): Promise<string | null>;
  setItemAsync(key: string, value: string): Promise<void>;
  removeItemAsync(key: string): Promise<boolean>;
  getAllKeysAsync(): Promise<string[]>;
};

function record(vault: VaultSnapshot, identity: Identity) {
  return [vault.vaultId, identity.pubkey, identity.addedAt].join(':');
}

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
    return identity && names.get(record(vault, identity));
  }
  return {
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    name: nameOf,
    selected: (vault: VaultSnapshot) => nameOf(vault, vault.selectedPubkey),
    reconcile(vault: VaultSnapshot) {
      return serialize(async () => {
        const live = new Set(vault.identities.map(identity => record(vault, identity)));
        const keys = await storage.getAllKeysAsync();
        const entries = await Promise.all(keys.map(async key => {
          if (!live.has(key)) { await storage.removeItemAsync(key); return null; }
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
        const key = record(vault, identity), value = boundedPublishedTitle(input);
        if (value) { await storage.setItemAsync(key, value); names.set(key, value); }
        else { await storage.removeItemAsync(key); names.delete(key); }
        notify();
      });
    },
  };
}
export type LocalKeyNames = ReturnType<typeof createLocalKeyNames>;
