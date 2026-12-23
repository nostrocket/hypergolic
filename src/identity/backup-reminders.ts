import type {Identity, VaultSnapshot} from '../security/identity-vault-model.ts';

type Storage = {
  getItemAsync(key: string): Promise<string | null>;
  setItemAsync(key: string, value: string): Promise<void>;
  removeItemAsync(key: string): Promise<boolean>;
  getAllKeysAsync(): Promise<string[]>;
};
/** The identity in use, and whether this device's own key signs for it. */
export type ReminderAccount = Readonly<{vault: VaultSnapshot; signsLocally: boolean}>;
type State = 'published' | 'backed-up';

const record = (vault: VaultSnapshot, identity: Identity) => [vault.vaultId, identity.pubkey, identity.addedAt].join(':');

/**
 * Remembers which keys made on this device have published something and have no confirmed backup.
 * An imported key came from somewhere else, so it never gets a reminder.
 */
export function createBackupReminders(storage: Storage) {
  const states = new Map<string, State>();
  const listeners = new Set<() => void>();
  let readAccount: () => ReminderAccount | null = () => null;
  let tail = Promise.resolve();
  const notify = () => { for (const listener of listeners) listener(); };
  function serialize(operation: () => Promise<void>) {
    const result = tail.then(operation);
    tail = result.catch(() => undefined);
    return result;
  }
  function selected() {
    const account = readAccount();
    const identity = account?.vault.identities.find(item => item.pubkey === account.vault.selectedPubkey);
    return account && identity ? {pubkey: identity.pubkey, key: record(account.vault, identity),
      eligible: account.signsLocally && identity.origin === 'generated'} : null;
  }
  // The screen follows at once. If saving fails, the next post or backup records it again.
  const save = (key: string, state: State) => {
    states.set(key, state);
    notify();
    return serialize(() => storage.setItemAsync(key, state));
  };
  return {
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    bind(read: () => ReminderAccount | null) { readAccount = read; notify(); },
    due(): boolean {
      const current = selected();
      return Boolean(current?.eligible && states.get(current.key) === 'published');
    },
    async published(pubkey: string) {
      const current = selected();
      if (current?.eligible && current.pubkey === pubkey && !states.has(current.key)) await save(current.key, 'published');
    },
    async backedUp() {
      const current = selected();
      if (current) await save(current.key, 'backed-up');
    },
    /** Drops the records of deleted identities. */
    reconcile(vault: VaultSnapshot) {
      return serialize(async () => {
        const live = new Set(vault.identities.map(identity => record(vault, identity)));
        const keys = await storage.getAllKeysAsync();
        const kept = await Promise.all(keys.map(async key => {
          if (!live.has(key)) { await storage.removeItemAsync(key); return null; }
          const value = await storage.getItemAsync(key);
          return value === 'published' || value === 'backed-up' ? [key, value] as const : null;
        }));
        states.clear();
        for (const entry of kept) if (entry) states.set(...entry);
        notify();
      });
    },
  };
}
export type BackupReminders = ReturnType<typeof createBackupReminders>;
