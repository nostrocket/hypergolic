import assert from 'node:assert/strict';
import { finalizeEvent, getPublicKey } from 'nostr-tools/pure';
import { NativeIdentityVault } from '../../src/security/native-identity-vault.ts';
import type { NativeVaultModule } from '../../src/security/native-vault-contract.ts';
import type { EffectAuthority } from '../../src/security/approval-service.ts';
import { captureEventSnapshot } from '../../src/security/event-snapshot.ts';
import { VaultError, type VaultSnapshot } from '../../src/security/identity-vault-model.ts';

// Disposable test data used only by this bridge double, never by the application.
export const secret = new Uint8Array(32).fill(17);
export const pubkey = getPublicKey(secret), second = getPublicKey(new Uint8Array(32).fill(18));
export const first: VaultSnapshot = { vaultId: 'native_vault_test_0001', revision: 1, selectedPubkey: pubkey,
  identities: [{ pubkey, addedAt: 1, origin: 'generated', status: 'active' }], pendingDeletion: null };
export const candidate = { handle: 'native_candidate_test_0001', pubkey: second };
export function harness() {
  let saved = first;
  const calls: string[] = [];
  const module: NativeVaultModule = {
    activateNativeVault: () => true,
    isNativeVaultAvailableAsync: async () => true,
    openNativeVaultAsync: async () => JSON.stringify(saved),
    recoverNativeVaultAsync: async () => { throw { code: 'AUTHORIZATION_DENIED' }; },
    createNativeIdentityAsync: async () => { calls.push('create'); saved = first; return JSON.stringify(saved); },
    prepareNativeImportAsync: async () => JSON.stringify(candidate),
    cancelNativeImport: handle => { calls.push(`cancel:${handle}`); },
    commitNativeImportAsync: async () => {
      calls.push('commit');
      saved = { ...saved, revision: saved.revision + 1, selectedPubkey: second,
        identities: [...saved.identities, { pubkey: second, addedAt: 2, origin: 'imported', status: 'active' }] };
      return JSON.stringify(saved);
    },
    addNativePublicIdentityAsync: async selected => {
      calls.push('public');
      saved = { ...saved, revision: saved.revision + 1, selectedPubkey: selected,
        identities: [...saved.identities, { pubkey: selected, addedAt: 2, origin: 'public', status: 'active' }] };
      return JSON.stringify(saved);
    },
    selectNativeIdentityAsync: async selected => {
      calls.push('select'); saved = { ...saved, revision: saved.revision + 1, selectedPubkey: selected };
      return JSON.stringify(saved);
    },
    isNativeVaultAuthenticationAvailableAsync: async () => true,
    showNativeBackupAsync: async () => { calls.push('backup'); },
    confirmNativeDeviceAsync: async purpose => { calls.push(`confirm:${purpose}`); return true; },
    createNativeEncryptedBackupAsync: async () => { calls.push('encrypt'); return true; },
    deliverNativeEncryptedBackupAsync: async method => { calls.push(`deliver:${method}`); return true; },
    discardNativeEncryptedBackup: () => { calls.push('discard'); },
    deleteNativeIdentityAsync: async target => {
      calls.push('delete'); saved = { ...saved, revision: saved.revision + 1, identities: saved.identities.filter(item => item.pubkey !== target) };
      return JSON.stringify(saved);
    },
    getNativeSigningMethodsAsync: async account => JSON.stringify({ vaultId: saved.vaultId, revision: saved.revision,
      pubkey: account, selectedMethod: 'local', methods: [{ kind: 'local' }] }),
    prepareNativeRemoteConnectionAsync: async () => JSON.stringify(candidate),
    cancelNativeRemoteConnection: handle => { calls.push(`cancel-remote:${handle}`); },
    commitNativeRemoteConnectionAsync: async () => { throw new VaultError('SIGNER_UNSUPPORTED'); },
    prepareNativeRemoteRefreshAsync: async () => JSON.stringify({ handle: 'native_refresh_test_0001', pubkey }),
    cancelNativeRemoteRefresh: handle => { calls.push(`cancel-refresh:${handle}`); },
    commitNativeRemoteRefreshAsync: async () => { throw new VaultError('SIGNER_UNSUPPORTED'); },
    prepareNativeAndroidSignerAsync: async () => JSON.stringify(candidate),
    cancelNativeAndroidSigner: handle => { calls.push(`cancel-android:${handle}`); },
    commitNativeAndroidSignerAsync: async () => { throw new VaultError('SIGNER_UNSUPPORTED'); },
    selectNativeSigningMethodAsync: async () => { throw new VaultError('SIGNER_UNSUPPORTED'); },
    disconnectNativeSigningMethodAsync: async () => { throw new VaultError('SIGNER_UNSUPPORTED'); },
    deleteNativeLocalKeyAsync: async () => { throw new VaultError('SIGNER_UNSUPPORTED'); },
    nativeSigningHandoffState: () => null,
    nativeRemotePreparationHandoffState: () => null,
    cancelNativeVaultAction: () => { calls.push('cancel-action'); },
    reviewAndSignNativeEventAsync: async (kind, token, wire, vaultId, revision, review) => {
      calls.push(`sign:${kind}:${token}`);
      if (review !== null) calls.push(`review:${review}`);
      assert.equal(vaultId, saved.vaultId); assert.equal(revision, saved.revision);
      return JSON.stringify(finalizeEvent(JSON.parse(wire), secret));
    },
    cancelNativeSigning: (kind, token) => { calls.push(`cancel-sign:${kind}:${token}`); },
  };
  return { module, calls, vault: new NativeIdentityVault(module) };
}

/** Public keys used only as account names. No secret for them exists in these tests. */
export const account = (n: number) => n.toString(16).padStart(2, '0').repeat(32);
/** Accounts kept by the native side of the bridge. Reopening a vault reads the same saved inventory. */
export class NativeAccounts {
  saved: VaultSnapshot = { vaultId: 'native_accounts_test_0001', revision: 1, selectedPubkey: account(1),
    identities: [{ pubkey: account(1), addedAt: 1, origin: 'generated', status: 'active' }], pendingDeletion: null };
  /** Completed durable writes, in order. */
  writes: string[] = [];
  authCalls = 0;
  authActive = true;
  /** Runs while native-owned data for a deleted account is marked, before device authentication. */
  onPrepareErasure: (() => void) | null = null;
  private importTarget = 2;
  private sequence = 0;
  private readonly candidates = new Map<string, string>();
  readonly module: NativeVaultModule = {
    ...harness().module,
    openNativeVaultAsync: async () => JSON.stringify(this.saved),
    prepareNativeImportAsync: async (vaultId, revision) => {
      this.expect(vaultId, revision);
      if (this.importTarget < 1) throw { code: 'INVALID_NSEC' };
      const handle = `native_accounts_import_${++this.sequence}`, selected = account(this.importTarget);
      this.candidates.set(handle, selected);
      return JSON.stringify({ handle, pubkey: selected });
    },
    cancelNativeImport: handle => { this.candidates.delete(handle); },
    commitNativeImportAsync: async (handle, vaultId, revision) => {
      this.expect(vaultId, revision);
      const selected = this.candidates.get(handle);
      if (!selected) throw { code: 'AUTHORIZATION_DENIED' };
      this.candidates.delete(handle);
      return this.write('import', { selectedPubkey: selected, identities: [...this.saved.identities,
        { pubkey: selected, addedAt: this.saved.revision + 1, origin: 'imported', status: 'active' }] });
    },
    selectNativeIdentityAsync: async (selected, vaultId, revision) => {
      this.expect(vaultId, revision);
      return this.write('select', { selectedPubkey: selected });
    },
    deleteNativeIdentityAsync: async (target, vaultId, revision) => {
      this.expect(vaultId, revision);
      this.authCalls++;
      if (!this.authActive) throw { code: 'AUTHORIZATION_DENIED' };
      return this.write('delete', { identities: this.saved.identities.filter(item => item.pubkey !== target) });
    },
    getNativeSigningMethodsAsync: async (selected, vaultId, revision) => {
      this.expect(vaultId, revision);
      return JSON.stringify({ vaultId, revision, pubkey: selected, selectedMethod: 'local', methods: [{ kind: 'local' }] });
    },
  };
  readonly vault = new NativeIdentityVault(this.module, {
    prepare: async () => { this.onPrepareErasure?.(); },
    reconcile: async () => {},
  });
  setImportTarget(value: number): void { this.importTarget = value; }
  private expect(vaultId: string, revision: number): void {
    assert.equal(vaultId, this.saved.vaultId); assert.equal(revision, this.saved.revision);
  }
  private write(kind: string, changes: Partial<VaultSnapshot>): string {
    this.saved = { ...this.saved, ...changes, revision: this.saved.revision + 1 };
    this.writes.push(kind);
    return JSON.stringify(this.saved);
  }
}
export const event = captureEventSnapshot({ kind: 1, created_at: 1_790_000_000, tags: [['t', 'native-vault']], content: 'Exact reviewed content' }, pubkey, ['wss://relay.damus.io/']);
export function authority(controller = new AbortController()): EffectAuthority {
  return { signal: controller.signal, assertActive() { if (controller.signal.aborted) throw new VaultError('AUTHORIZATION_DENIED'); },
    nativeSource: { kind: 'approval', token: 'native_source_token_0001' } };
}
