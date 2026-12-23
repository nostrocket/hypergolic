import type { VaultSnapshot } from './identity-vault-model.ts';
import type { SigningMethodKind } from './signing-methods.ts';

export type NativeSigningSource = Readonly<{
  kind: 'approval' | 'upload' | 'fixture-manifest' | 'fixture-upload';
  token: string;
}>;
export type NativeSigningHandoffState = 'pending' | 'resumed' | null;
export type NativeImportCandidate = Readonly<{ handle: string; pubkey: string }>;
export type NativeRemoteCandidate = Readonly<{ handle: string; pubkey: string }>;
export type NativeAndroidSignerCandidate = Readonly<{ handle: string; pubkey: string }>;

export type EncryptedBackupDelivery = 'save' | 'share' | 'copy';

/** AppContext-bound, public-only Expo surface. Secret entry and approval are native UI. */
export interface NativeVaultModule {
  activateNativeVault(): boolean;
  isNativeVaultAvailableAsync(): Promise<boolean>;
  /** A new installation has no identities and no selection. Nothing is stored until one of the first-run calls succeeds. */
  openNativeVaultAsync(): Promise<string>;
  /** Refused once any identity exists. */
  /** After a failed open only: an empty vault whose first import keeps the damaged record beside it. */
  recoverNativeVaultAsync(): Promise<string>;
  createNativeIdentityAsync(vaultId: string, revision: number): Promise<string>;
  prepareNativeImportAsync(vaultId: string, revision: number): Promise<string | null>;
  cancelNativeImport(handle: string): void;
  commitNativeImportAsync(handle: string, vaultId: string, revision: number): Promise<string>;
  addNativePublicIdentityAsync(pubkey: string, vaultId: string, revision: number): Promise<string>;
  selectNativeIdentityAsync(pubkey: string, vaultId: string, revision: number): Promise<string>;
  isNativeVaultAuthenticationAvailableAsync(): Promise<boolean>;
  showNativeBackupAsync(pubkey: string, vaultId: string, revision: number): Promise<void>;
  /** Android 8 to 10 confirm the screen lock on a system page first. Newer systems return true at once. */
  confirmNativeDeviceAsync(purpose: 'backup' | 'removal'): Promise<boolean>;
  /** Native keeps the encrypted text. False means the person cancelled the password step. */
  createNativeEncryptedBackupAsync(pubkey: string, vaultId: string, revision: number): Promise<boolean>;
  /** False means the person closed the system screen without choosing. */
  deliverNativeEncryptedBackupAsync(method: EncryptedBackupDelivery): Promise<boolean>;
  discardNativeEncryptedBackup(): void;
  deleteNativeIdentityAsync(pubkey: string, vaultId: string, revision: number): Promise<string>;
  getNativeSigningMethodsAsync(pubkey: string, vaultId: string, revision: number): Promise<string>;
  prepareNativeRemoteConnectionAsync(vaultId: string, revision: number, attemptId: string): Promise<string | null>;
  cancelNativeRemoteConnection(handle: string): void;
  commitNativeRemoteConnectionAsync(handle: string, vaultId: string, revision: number): Promise<string>;
  prepareNativeRemoteRefreshAsync(pubkey: string, vaultId: string, revision: number, attemptId: string): Promise<string | null>;
  cancelNativeRemoteRefresh(handle: string): void;
  commitNativeRemoteRefreshAsync(handle: string, vaultId: string, revision: number): Promise<string>;
  prepareNativeAndroidSignerAsync(vaultId: string, revision: number, attemptId: string): Promise<string | null>;
  cancelNativeAndroidSigner(handle: string): void;
  commitNativeAndroidSignerAsync(handle: string, vaultId: string, revision: number): Promise<string>;
  selectNativeSigningMethodAsync(pubkey: string, method: SigningMethodKind, vaultId: string, revision: number): Promise<string>;
  disconnectNativeSigningMethodAsync(pubkey: string, method: 'nip46' | 'nip55', vaultId: string, revision: number): Promise<string>;
  deleteNativeLocalKeyAsync(pubkey: string, vaultId: string, revision: number): Promise<string>;
  nativeSigningHandoffState(kind: NativeSigningSource['kind'], token: string): NativeSigningHandoffState;
  nativeRemotePreparationHandoffState(vaultId: string, revision: number, attemptId: string): NativeSigningHandoffState;
  cancelNativeVaultAction(): void;
  reviewAndSignNativeEventAsync(kind: NativeSigningSource['kind'], token: string,
    unsignedJSON: string, vaultId: string, revision: number, reviewJSON: string | null): Promise<string>;
  decryptNativeBookmarksAsync?(pubkey: string, signedJSON: string, vaultId: string, revision: number): Promise<string>;
  decryptNativeDirectMessageAsync?(pubkey: string, eventJSON: string, vaultId: string, revision: number): Promise<string>;
  encryptNativeDirectMessageAsync?(pubkey: string, recipient: string, plaintext: string, legacy: boolean, vaultId: string, revision: number): Promise<string>;
  encryptNativeBookmarksAsync?(pubkey: string, tagsJSON: string, vaultId: string, revision: number): Promise<string>;
  cancelNativeSigning(kind: NativeSigningSource['kind'], token: string): void;
}

/** Native returns the same public inventory after a durable write and readback. */
export type NativeVaultSnapshot = VaultSnapshot;
