export const MAX_IDENTITIES = 16;

export type Identity = Readonly<{
  pubkey: string;
  addedAt: number;
  origin: 'generated' | 'imported' | 'connected' | 'public';
}>;

export type VaultErrorCode =
  | 'INVALID_NSEC'
  | 'INVALID_SECRET'
  | 'CORRUPT_METADATA'
  | 'STORAGE_FAILURE'
  | 'VAULT_READ_UNAVAILABLE'
  | 'READBACK_FAILED'
  | 'RECOVERY_REQUIRED'
  | 'NOT_READY'
  | 'NOT_FOUND'
  | 'LIMIT_REACHED'
  | 'DELETE_SELECTED'
  | 'AUTHORIZATION_DENIED'
  | 'REVIEW_DECLINED'
  | 'REVIEW_PAUSED'
  | 'PENDING_DELETION'
  | 'INVALID_SIGNER_CONNECTION'
  | 'SIGNER_ALREADY_CONNECTED'
  | 'SIGNER_UNAVAILABLE' | 'SIGNER_RELAYS_CHANGED'
  | 'SIGNER_REJECTED'
  | 'SIGNER_EXPIRED'
  | 'SIGNER_RESPONSE_INVALID'
  | 'SIGNER_UNCERTAIN'
  | 'SIGNER_UNSUPPORTED'
  | 'SIGNER_IDENTITY_CHANGED'
  | 'SIGNER_APP_FAILED'
  | 'LOCAL_KEY_UNAVAILABLE';

export class VaultError extends Error {
  readonly code: VaultErrorCode;

  constructor(code: VaultErrorCode, reason: string = code) {
    super(reason);
    this.name = 'VaultError';
    this.code = code;
  }
}

export type VaultSnapshot = Readonly<{
  vaultId: string;
  revision: number;
  selectedPubkey: string;
  identities: readonly (Identity & { status: 'active' | 'deleting' })[];
  pendingDeletion: string | null;
}>;

const HEX = /^[0-9a-f]{64}$/;

const own = (value: object, key: string) => Object.prototype.hasOwnProperty.call(value, key);

export function pubkey(value: unknown): value is string {
  return typeof value === 'string' && value.length === 64 && HEX.test(value);
}

export function record(value: unknown): Record<string, unknown> {
  if (
    typeof value !== 'object'
    || value === null
    || Array.isArray(value)
    || Object.getPrototypeOf(value) !== Object.prototype
    || Object.values(Object.getOwnPropertyDescriptors(value)).some(descriptor => !own(descriptor, 'value'))
  ) {
    throw new VaultError('CORRUPT_METADATA');
  }
  return value as Record<string, unknown>;
}

export function fields(value: Record<string, unknown>, keys: string[]): void {
  if (Object.keys(value).length !== keys.length || keys.some(key => !own(value, key))) {
    throw new VaultError('CORRUPT_METADATA');
  }
}
