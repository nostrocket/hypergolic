import type {IdentitySession} from '../security/identity-transition.ts';
import type {Identity, VaultSnapshot} from '../security/identity-vault-model.ts';
import {publicKey} from '../storage/codec.ts';

type Storage = {
  getItemSync(key: string): string | null;
  setItemSync(key: string, value: string): void;
};

const EMPTY: readonly string[] = Object.freeze([]);
const LIMIT = 256;

function record(vault: VaultSnapshot, identity: Identity) {
  return [vault.vaultId, identity.pubkey, identity.addedAt].join(':');
}

export function reconcileHardBlocks(storage: {getAllKeysSync(): string[]; removeItemSync(key: string): boolean}, vault: VaultSnapshot) {
  const live = new Set<string>();
  for (const identity of vault.identities) if (identity.status === 'active') live.add(record(vault, identity));
  for (const key of storage.getAllKeysSync()) if (!live.has(key)) storage.removeItemSync(key);
}

type BlockOwner = Pick<IdentitySession, 'vault' | 'epoch'>;

function accountKey(session: BlockOwner) {
  const {vault} = session;
  const identity = vault.identities.find(row => row.pubkey === vault.selectedPubkey && row.status === 'active');
  if (!identity) throw Error('Identity unavailable');
  return record(vault, identity);
}

export function createHardBlocks(storage: Storage, selected: () => BlockOwner | null) {
  const listeners = new Set<() => void>();
  let loaded: {key: string; pubkeys: readonly string[]; blocked: ReadonlySet<string>} | null = null;

  function forAccount(key: string) {
    if (loaded?.key === key) return loaded;
    const stored = storage.getItemSync(key);
    const input: unknown = stored === null ? [] : JSON.parse(stored);
    if (!Array.isArray(input) || input.length > LIMIT) throw Error('Invalid block list');
    const pubkeys = input.length > 0 ? Object.freeze(input.map(publicKey)) : EMPTY;
    const blocked = new Set(pubkeys);
    if (blocked.size !== pubkeys.length) throw Error('Invalid block list');
    loaded = {key, pubkeys, blocked};
    return loaded;
  }

  function assertSelected(user: string) {
    const session = selected();
    if (session?.vault.selectedPubkey !== user) throw Error('Identity unavailable');
    return session;
  }

  return Object.freeze({
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    getSnapshot(): readonly string[] | null {
      try {
        const session = selected();
        return session ? forAccount(accountKey(session)).pubkeys : null;
      } catch { return null; }
    },
    read(user: string) {
      return forAccount(accountKey(assertSelected(user))).pubkeys;
    },
    allows(user: string, author: string) {
      try { return !forAccount(accountKey(assertSelected(user))).blocked.has(author); }
      catch { return false; }
    },
    update(expected: BlockOwner, authorKey: string, block: boolean) {
      if (selected() !== expected) throw Error('Identity changed');
      const author = publicKey(authorKey);
      if (author === expected.vault.selectedPubkey) throw Error('Choose a different identity');
      const key = accountKey(expected), current = forAccount(key);
      if (current.blocked.has(author) === block) return;
      const pubkeys = Object.freeze(block ? [...current.pubkeys, author] : current.pubkeys.filter(pubkey => pubkey !== author));
      if (pubkeys.length > LIMIT) throw Error('Block list full');
      storage.setItemSync(key, JSON.stringify(pubkeys));
      loaded = {key, pubkeys, blocked: new Set(pubkeys)};
      for (const listener of listeners) listener();
    },
  });
}
export type HardBlocks = ReturnType<typeof createHardBlocks>;
