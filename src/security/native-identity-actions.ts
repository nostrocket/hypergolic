import { VaultError } from './identity-vault-model.ts';
import type { NativeIdentityVault } from './native-identity-vault.ts';
import type { EncryptedBackupDelivery } from './native-vault-contract.ts';

type SettingsContext = Readonly<{ selectedPubkey: string; revision: number }>;
type BackupRequest = SettingsContext & Readonly<{ pubkey: string }>;
export interface IdentitySettingsActions {
  beginSettings(context: SettingsContext): Promise<void>;
  endSettings(): void;
  backgroundSettings(): void;
  cancelDeletion(): void;
  cancelBackup(): void;
  showBackup(request: BackupRequest): Promise<void>;
  /** Call before a protected action. It can send the app to the background on Android 8 to 10. */
  confirmDevice(purpose: 'backup' | 'removal'): Promise<boolean>;
  /** Native keeps the result until it is discarded, Settings ends or the selected identity changes. */
  createEncryptedBackup(request: BackupRequest): Promise<boolean>;
  deliverEncryptedBackup(method: EncryptedBackupDelivery): Promise<boolean>;
  discardEncryptedBackup(): void;
  /** The person says they wrote down the private key they were shown. */
  confirmWrittenBackup(): void;
  /** A review stays open while a system screen that it opened covers the app. */
  staysOpen(): boolean;
  isDeletionAvailable(): Promise<boolean>;
  isBackupAvailable(): Promise<boolean>;
  dispose(): void;
}

/** Presentation lifetime only. Native code performs fresh authentication and owns key access. */
export function createNativeIdentityActions(vault: NativeIdentityVault, onBackedUp: () => void = () => undefined): IdentitySettingsActions {
  let context: SettingsContext | null = null;
  let disposed = false;
  let backup: { context: SettingsContext } | null = null;
  let confirming = false, holding = false;
  const cancel = () => vault.module.cancelNativeVaultAction();
  const discardEncryptedBackup = () => {
    if (!holding) return;
    holding = false;
    vault.module.discardNativeEncryptedBackup();
  };
  const cancelBackup = () => {
    discardEncryptedBackup();
    if (!backup) return;
    backup = null; context = null; cancel();
  };
  const endSettings = () => { discardEncryptedBackup(); context = null; backup = null; cancel(); };
  const available = async () => {
    if (disposed) return false;
    try { return await vault.module.isNativeVaultAuthenticationAvailableAsync() === true && !disposed; }
    catch { return false; }
  };
  const protectedBackup = async <T>(request: BackupRequest, show: (pubkey: string, vaultId: string, revision: number) => Promise<T>): Promise<T> => {
    const current = vault.getSnapshot(), captured = context;
    if (disposed || backup || !captured || request.pubkey !== current.selectedPubkey ||
        request.selectedPubkey !== captured.selectedPubkey || request.revision !== captured.revision ||
        current.revision !== captured.revision || current.selectedPubkey !== captured.selectedPubkey) throw new VaultError('AUTHORIZATION_DENIED');
    const operation = { context: captured };
    backup = operation;
    try {
      const result = await show(request.pubkey, current.vaultId, current.revision);
      if (disposed || backup !== operation || context !== operation.context) {
        throw new VaultError('AUTHORIZATION_DENIED');
      }
      return result;
    } finally {
      if (backup === operation) backup = null;
    }
  };
  return Object.freeze<IdentitySettingsActions>({
    async beginSettings(expected) {
      const current = vault.getSnapshot();
      if (disposed || current.selectedPubkey !== expected.selectedPubkey || current.revision !== expected.revision) throw new VaultError('AUTHORIZATION_DENIED');
      endSettings();
      context = Object.freeze({ selectedPubkey: expected.selectedPubkey, revision: expected.revision });
    },
    endSettings,
    backgroundSettings() { context = null; cancelBackup(); },
    cancelDeletion: cancel,
    cancelBackup,
    showBackup: request => protectedBackup(request, (pubkey, vaultId, revision) =>
      vault.module.showNativeBackupAsync(pubkey, vaultId, revision)),
    async createEncryptedBackup(request) {
      holding = await protectedBackup(request, (pubkey, vaultId, revision) =>
        vault.module.createNativeEncryptedBackupAsync(pubkey, vaultId, revision)) === true;
      return holding;
    },
    async deliverEncryptedBackup(method) {
      if (disposed || !holding) throw new VaultError('AUTHORIZATION_DENIED');
      const delivered = await vault.module.deliverNativeEncryptedBackupAsync(method) === true;
      if (delivered) onBackedUp();
      return delivered;
    },
    discardEncryptedBackup,
    confirmWrittenBackup: onBackedUp,
    async confirmDevice(purpose) {
      if (disposed || confirming) return false;
      confirming = true;
      try {
        // Leaving the app retired the native session, so start it again for the action that follows.
        return await vault.module.confirmNativeDeviceAsync(purpose) === true && !disposed && vault.module.activateNativeVault() === true;
      } finally { confirming = false; }
    },
    staysOpen: () => confirming || holding,
    isDeletionAvailable: available,
    isBackupAvailable: available,
    dispose() { disposed = true; endSettings(); },
  });
}
