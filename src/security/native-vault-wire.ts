import { MAX_IDENTITIES, VaultError, type VaultErrorCode, type VaultSnapshot } from './identity-vault-model.ts';
import { SIGNER_FAILURE_CODES } from './signing-methods.ts';

/** Checks everything the native vault returns before the app uses it. */
export const keyPattern = /^[0-9a-f]{64}$/;
export const handlePattern = /^[A-Za-z0-9_-]{16,128}$/;
export const recoverable = new Set<VaultErrorCode>(['VAULT_READ_UNAVAILABLE', 'INVALID_NSEC', 'LIMIT_REACHED', 'NOT_FOUND', 'DELETE_SELECTED', 'AUTHORIZATION_DENIED', ...SIGNER_FAILURE_CODES]);
const knownErrors = new Set<VaultErrorCode>([...recoverable, 'INVALID_SECRET', 'CORRUPT_METADATA', 'STORAGE_FAILURE',
  'READBACK_FAILED', 'RECOVERY_REQUIRED', 'NOT_READY', 'PENDING_DELETION', 'REVIEW_DECLINED', 'REVIEW_PAUSED']);
export function object(value: unknown, fields: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).length !== fields.length || fields.some(field => !Object.hasOwn(value, field))) {
    throw new VaultError('CORRUPT_METADATA');
  }
  return value as Record<string, unknown>;
}
export function parse(raw: string, maximum = 16_384): unknown {
  if (typeof raw !== 'string' || raw.length > maximum) throw new VaultError('CORRUPT_METADATA');
  try { return JSON.parse(raw) as unknown; } catch { throw new VaultError('CORRUPT_METADATA'); }
}
export function captureNativeVaultSnapshot(raw: string): VaultSnapshot {
  const value = object(parse(raw), ['vaultId', 'revision', 'selectedPubkey', 'identities', 'pendingDeletion']);
  if (typeof value.vaultId !== 'string' || value.vaultId !== value.vaultId.trim() || !handlePattern.test(value.vaultId) ||
      !Number.isSafeInteger(value.revision) || (value.revision as number) < 1 ||
      typeof value.selectedPubkey !== 'string' || value.selectedPubkey.length !== 64 || !keyPattern.test(value.selectedPubkey) ||
      value.pendingDeletion !== null || !Array.isArray(value.identities) ||
      value.identities.length < 1 || value.identities.length > MAX_IDENTITIES) throw new VaultError('CORRUPT_METADATA');
  const identities = value.identities.map(item => {
    const entry = object(item, ['pubkey', 'addedAt', 'origin', 'status']);
    if (typeof entry.pubkey !== 'string' || entry.pubkey.length !== 64 || !keyPattern.test(entry.pubkey) ||
        !Number.isSafeInteger(entry.addedAt) || (entry.addedAt as number) < 0 ||
        (entry.origin !== 'generated' && entry.origin !== 'imported' && entry.origin !== 'connected' && entry.origin !== 'public') || entry.status !== 'active') throw new VaultError('CORRUPT_METADATA');
    return Object.freeze({ pubkey: entry.pubkey, addedAt: entry.addedAt as number, origin: entry.origin, status: entry.status });
  });
  if (new Set(identities.map(item => item.pubkey)).size !== identities.length ||
      !identities.some(item => item.pubkey === value.selectedPubkey)) throw new VaultError('CORRUPT_METADATA');
  return Object.freeze({ vaultId: value.vaultId, revision: value.revision as number, selectedPubkey: value.selectedPubkey,
    identities: Object.freeze(identities), pendingDeletion: null });
}
/** A new installation: an identified vault that holds nobody yet. Anything else must be a complete snapshot. */
export function captureEmptyVault(raw: string): VaultSnapshot | null {
  const value = object(parse(raw), ['vaultId', 'revision', 'selectedPubkey', 'identities', 'pendingDeletion']);
  if (!Array.isArray(value.identities) || value.identities.length > 0) return null;
  if (value.selectedPubkey !== null || value.pendingDeletion !== null || value.revision !== 1 ||
      typeof value.vaultId !== 'string' || value.vaultId !== value.vaultId.trim() || !handlePattern.test(value.vaultId)) throw new VaultError('CORRUPT_METADATA');
  return Object.freeze({ vaultId: value.vaultId, revision: 1, selectedPubkey: '', identities: Object.freeze([]), pendingDeletion: null });
}
export function nativeError(error: unknown): VaultError {
  if (error instanceof VaultError) return error;
  const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
  return new VaultError(typeof code === 'string' && knownErrors.has(code as VaultErrorCode) ? code as VaultErrorCode : 'STORAGE_FAILURE');
}
