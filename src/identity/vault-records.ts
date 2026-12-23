import type {Identity, VaultSnapshot} from '../security/identity-vault-model.ts';

/** Names what is stored for one saved identity. Adding the same identity again starts a new record. */
export function identityRecord(vault: VaultSnapshot, identity: Identity) {
  return [vault.vaultId, identity.pubkey, identity.addedAt].join(':');
}

/**
 * Sorts stored keys against the open vault. Only a restore from a backup, which replaces a damaged vault on this device,
 * lets an identity keep what it had there. In every other case a record outside the vault is stale.
 */
export function sortIdentityRecords(keys: readonly string[], vault: VaultSnapshot, restored: boolean) {
  const live = new Map<string, string>();
  for (const identity of vault.identities) if (identity.status === 'active') live.set(identity.pubkey, identityRecord(vault, identity));
  const current = new Set(live.values()), taken = new Set(keys.filter(key => current.has(key)));
  const moves: [from: string, to: string][] = [], stale: string[] = [];
  for (const key of keys) {
    if (current.has(key)) continue;
    const to = restored ? live.get(key.split(':')[1]) : undefined;
    if (to && !taken.has(to)) { moves.push([key, to]); taken.add(to); }
    else stale.push(key);
  }
  return {moves, stale, kept: [...taken]};
}
