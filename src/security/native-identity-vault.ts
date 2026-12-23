import {MEMBER_LISTS} from '../lists/public-members.ts';
import {deniedNappletPublication} from './publication-policy.ts';
import { commitPrepared, untilStored } from './first-identity.ts';
import { captureEmptyVault, captureNativeVaultSnapshot, handlePattern, keyPattern, nativeError, object, parse, recoverable } from './native-vault-wire.ts';
import { VaultError, type VaultErrorCode, type VaultSnapshot } from './identity-vault-model.ts';
import { validateSignedEvent, type VerifiedSignedEvent } from './signed-event.ts';
import { uploadSigningSnapshot, type UploadSnapshot } from '../uploads/upload-snapshot.ts';
import type { EventSnapshot } from './event-snapshot.ts';
import type { EffectAuthority } from './approval-service.ts';
import { captureSigningMethods, type SigningMethodKind, type SigningMethodsSnapshot } from './signing-methods.ts';
import type { NativeSigningHandoffState, NativeImportCandidate, NativeRemoteCandidate, NativeAndroidSignerCandidate, NativeSigningSource, NativeVaultModule } from './native-vault-contract.ts';

export interface IdentityVaultPort {
  getSnapshot(): VaultSnapshot;
  prepareImport(): Promise<NativeImportCandidate | null>;
  cancelImportPreparation?(): void;
  cancelImport(candidate: NativeImportCandidate): void;
  commitImport(candidate: NativeImportCandidate): Promise<VaultSnapshot>;
  addPublicIdentity?(pubkey: string): Promise<VaultSnapshot>;
  select(pubkey: string): Promise<VaultSnapshot>;
  getSigningMethods(pubkey: string): Promise<SigningMethodsSnapshot>;
  prepareRemoteConnection(): Promise<NativeRemoteCandidate | null>;
  cancelRemotePreparation(): void;
  isRemotePreparationHandoffPending(): boolean;
  cancelRemoteConnection(candidate: NativeRemoteCandidate): void;
  commitRemoteConnection(candidate: NativeRemoteCandidate): Promise<VaultSnapshot>;
  prepareRemoteRefresh(pubkey: string): Promise<NativeRemoteCandidate | null>;
  cancelRemoteRefresh(candidate: NativeRemoteCandidate): void;
  commitRemoteRefresh(candidate: NativeRemoteCandidate): Promise<VaultSnapshot>;
  prepareAndroidSigner(): Promise<NativeAndroidSignerCandidate | null>;
  cancelAndroidSigner(candidate: NativeAndroidSignerCandidate): void;
  commitAndroidSigner(candidate: NativeAndroidSignerCandidate): Promise<VaultSnapshot>;
  selectSigningMethod(pubkey: string, method: SigningMethodKind): Promise<VaultSnapshot>;
  disconnectSigningMethod(pubkey: string, method: 'nip46' | 'nip55'): Promise<VaultSnapshot>;
  deleteLocalKey(pubkey: string): Promise<VaultSnapshot>;
  cancelAction(): void;
  deleteIdentity?(pubkey: string, assertActive?: () => void): Promise<VaultSnapshot>;
}

/** First-run choices. Each one resolves false when the person backs out, and then nothing is stored. */
export interface IdentitySetup {
  create(): Promise<boolean>;
  importKey(): Promise<boolean>;
  connectRemote(): Promise<boolean>;
  connectAndroid(): Promise<boolean>;
  cancel(): void;
}

/** Offered when the stored record cannot be opened. It resolves to false when the person changes their mind. */
export interface IdentityRecovery {
  readonly code: VaultErrorCode;
  /** Takes one key or encrypted backup in the native panel, keeps the damaged record and stores that identity. */
  restore(): Promise<boolean>;
}
let preparationSequence = 0;
function denied(): never { throw new VaultError('AUTHORIZATION_DENIED'); }

/** Public metadata cache; native storage, candidate handles and review own all key operations. */
export class NativeIdentityVault implements IdentityVaultPort {
  private snapshot: VaultSnapshot | null = null;
  private restored = false;
  private busy = false;
  private readonly usedAuthorities = new WeakSet<object>();
  private readonly candidates = new WeakSet<NativeImportCandidate>();
  private readonly remoteCandidates = new WeakSet<NativeRemoteCandidate>();
  private readonly refreshCandidates = new WeakSet<NativeRemoteCandidate>();
  private readonly androidCandidates = new WeakSet<NativeAndroidSignerCandidate>();
  private remotePreparation: Readonly<{ vaultId: string; revision: number; attemptId: string }> | null = null;
  readonly module: NativeVaultModule;
  private readonly erasedData?: {
    prepare(vault:string,account:string):Promise<void>;
    reconcile(snapshot:VaultSnapshot,restored:boolean):Promise<void>;
  };
  constructor(module:NativeVaultModule, erasedData?:NativeIdentityVault['erasedData']) {
    this.module=module;this.erasedData=erasedData;
  }
  getSnapshot(): VaultSnapshot { if (!this.snapshot) throw new VaultError('NOT_READY'); return this.snapshot; }
  private activate(): void { if (this.module.activateNativeVault() !== true) denied(); }
  private async operation<T>(work: () => Promise<T>, readOnly = false): Promise<T> {
    if (this.busy) denied();
    this.busy = true;
    try { this.activate(); return await work(); }
    catch (error) {
      const failure = nativeError(error);
      const temporaryRead = readOnly && failure.code === 'STORAGE_FAILURE';
      if (!temporaryRead && !recoverable.has(failure.code)) this.snapshot = null;
      throw failure;
    } finally { this.busy = false; }
  }
  private accept(raw: string, previous?: VaultSnapshot): VaultSnapshot {
    const next = captureNativeVaultSnapshot(raw);
    if (previous && (next.vaultId !== previous.vaultId || next.revision < previous.revision ||
        (next.revision === previous.revision && JSON.stringify(next) !== JSON.stringify(previous)))) throw new VaultError('CORRUPT_METADATA');
    this.snapshot = next;
    return next;
  }
  async open(waitForRetry?: () => Promise<void>, present?: (setup: IdentitySetup) => void,
    presentRecovery?: (recovery: IdentityRecovery) => void): Promise<VaultSnapshot> {
    for (;;) {
      try {
        const opened = await this.openStored(presentRecovery);
        if (opened.identities.length === 0) {
          if (!present) throw new VaultError('NOT_READY');
          this.snapshot = opened;
          await this.chooseFirst(present);
        }
        const snapshot = this.getSnapshot();
        await this.operation(async () => { await this.erasedData?.reconcile(snapshot, this.restored); });
        return snapshot;
      }
      catch (error) {
        if (!(error instanceof VaultError) || error.code !== 'VAULT_READ_UNAVAILABLE' || !waitForRetry) throw error;
        await waitForRetry();
      }
    }
  }
  private async openStored(presentRecovery?: (recovery: IdentityRecovery) => void): Promise<VaultSnapshot> {
    try {
      return await this.operation(async () => {
        const raw = await this.module.openNativeVaultAsync();
        return captureEmptyVault(raw) ?? this.accept(raw);
      });
    } catch (error) {
      const { code } = nativeError(error);
      if (!presentRecovery || (code !== 'RECOVERY_REQUIRED' && code !== 'CORRUPT_METADATA')) throw error;
      await untilStored(optional => presentRecovery(Object.freeze<IdentityRecovery>({ code, restore: optional(() => this.restore()) })));
      this.restored = true;
      return this.getSnapshot();
    }
  }
  private chooseFirst(present: (setup: IdentitySetup) => void): Promise<void> {
    return untilStored((optional, attempt) => present(Object.freeze<IdentitySetup>({
      create: attempt(async () => { await this.createFirst(); return true; }),
      importKey: optional(() => this.importFirst()),
      connectRemote: optional(() => commitPrepared(this.prepareRemoteConnection(), candidate => this.commitRemoteConnection(candidate))),
      connectAndroid: optional(() => commitPrepared(this.prepareAndroidSigner(), candidate => this.commitAndroidSigner(candidate))),
      cancel: () => this.cancelRemotePreparation(),
    })));
  }
  private importFirst(): Promise<boolean> {
    return commitPrepared(this.prepareImport(), candidate => this.commitImport(candidate));
  }
  private async restore(): Promise<boolean> {
    // A second attempt continues with the vault that the first one opened.
    if (!this.snapshot) await this.operation(async () => {
      const opened = captureEmptyVault(await this.module.recoverNativeVaultAsync());
      if (!opened) throw new VaultError('CORRUPT_METADATA');
      this.snapshot = opened;
    });
    return this.importFirst();
  }
  private createFirst(): Promise<VaultSnapshot> {
    return this.operation(async () => {
      const before = this.getSnapshot();
      if (before.identities.length > 0) denied();
      const next = captureNativeVaultSnapshot(await this.module.createNativeIdentityAsync(before.vaultId, before.revision));
      if (next.vaultId !== before.vaultId || next.identities.length !== 1 || next.identities[0].origin !== 'generated') throw new VaultError('CORRUPT_METADATA');
      this.snapshot = next;
      return next;
    });
  }
  prepareImport(): Promise<NativeImportCandidate | null> {
    return this.operation(async () => {
      const before = this.getSnapshot();
      const raw = await this.module.prepareNativeImportAsync(before.vaultId, before.revision);
      if (raw === null) return null;
      const value = object(parse(raw, 512), ['handle', 'pubkey']);
      if (typeof value.handle !== 'string' || value.handle !== value.handle.trim() || !handlePattern.test(value.handle) ||
          typeof value.pubkey !== 'string' || value.pubkey.length !== 64 || !keyPattern.test(value.pubkey)) throw new VaultError('CORRUPT_METADATA');
      const candidate = Object.freeze({ handle: value.handle, pubkey: value.pubkey });
      this.candidates.add(candidate);
      return candidate;
    });
  }
  cancelImportPreparation(): void { this.module.cancelNativeVaultAction(); }
  cancelImport(candidate: NativeImportCandidate): void {
    if (!this.candidates.delete(candidate)) return;
    this.module.cancelNativeImport(candidate.handle);
  }
  commitImport(candidate: NativeImportCandidate): Promise<VaultSnapshot> {
    return this.operation(async () => {
      if (!this.candidates.delete(candidate)) denied();
      const before = this.getSnapshot();
      const next = this.accept(await this.module.commitNativeImportAsync(candidate.handle, before.vaultId, before.revision), before);
      if (next.selectedPubkey !== candidate.pubkey) throw new VaultError('CORRUPT_METADATA');
      return next;
    });
  }
  addPublicIdentity(pubkey: string): Promise<VaultSnapshot> {
    return this.operation(async () => {
      const before = this.getSnapshot();
      if (!keyPattern.test(pubkey) || before.identities.some(identity => identity.pubkey === pubkey)) denied();
      const next = this.accept(await this.module.addNativePublicIdentityAsync(pubkey, before.vaultId, before.revision), before);
      if (next.selectedPubkey !== pubkey || next.revision !== before.revision + 1 ||
          next.identities.length !== before.identities.length + 1 ||
          next.identities.find(identity => identity.pubkey === pubkey)?.origin !== 'public' ||
          before.identities.some(identity => JSON.stringify(next.identities.find(item => item.pubkey === identity.pubkey)) !== JSON.stringify(identity))) {
        throw new VaultError('CORRUPT_METADATA');
      }
      return next;
    });
  }
  select(pubkey: string): Promise<VaultSnapshot> {
    return this.operation(async () => {
      const before = this.getSnapshot();
      if (!before.identities.some(item => item.pubkey === pubkey)) throw new VaultError('NOT_FOUND');
      const next = this.accept(await this.module.selectNativeIdentityAsync(pubkey, before.vaultId, before.revision), before);
      if (next.selectedPubkey !== pubkey) throw new VaultError('CORRUPT_METADATA');
      return next;
    });
  }
  getSigningMethods(pubkey: string): Promise<SigningMethodsSnapshot> {
    return this.operation(async () => {
      const before = this.getSnapshot();
      if (!before.identities.some(identity => identity.pubkey === pubkey)) throw new VaultError('NOT_FOUND');
      const raw = await this.module.getNativeSigningMethodsAsync(pubkey, before.vaultId, before.revision);
      if (this.getSnapshot() !== before) denied();
      return captureSigningMethods(raw, before, pubkey);
    }, true);
  }
  prepareRemoteConnection(): Promise<NativeRemoteCandidate | null> { return this.prepareSignerCandidate('connect'); }
  prepareRemoteRefresh(pubkey: string): Promise<NativeRemoteCandidate | null> { return this.prepareSignerCandidate('refresh', pubkey); }
  prepareAndroidSigner(): Promise<NativeAndroidSignerCandidate | null> {
    if (typeof this.module.prepareNativeAndroidSignerAsync !== 'function') return Promise.reject(new VaultError('SIGNER_UNSUPPORTED'));
    return this.prepareSignerCandidate('android');
  }
  private prepareSignerCandidate(kind: 'connect' | 'refresh' | 'android', refreshPubkey?: string): Promise<NativeRemoteCandidate | null> {
    return this.operation(async () => {
      const before = this.getSnapshot();
      if (refreshPubkey !== undefined && refreshPubkey !== before.selectedPubkey) denied();
      if (preparationSequence >= Number.MAX_SAFE_INTEGER) denied();
      const attempt = Object.freeze({ vaultId: before.vaultId, revision: before.revision,
        attemptId: `remote_preparation_${++preparationSequence}` });
      this.remotePreparation = attempt;
      let raw: string | null;
      try {
        if (kind === 'android') raw = await this.module.prepareNativeAndroidSignerAsync(before.vaultId, before.revision, attempt.attemptId);
        else if (kind === 'refresh') raw = await this.module.prepareNativeRemoteRefreshAsync(refreshPubkey!, before.vaultId, before.revision, attempt.attemptId);
        else raw = await this.module.prepareNativeRemoteConnectionAsync(before.vaultId, before.revision, attempt.attemptId);
      } finally { if (this.remotePreparation === attempt) this.remotePreparation = null; }
      if (raw === null) return null;
      const value = object(parse(raw, 512), ['handle', 'pubkey']);
      if (typeof value.handle !== 'string' || value.handle !== value.handle.trim() || !handlePattern.test(value.handle) ||
          typeof value.pubkey !== 'string' || value.pubkey.length !== 64 || !keyPattern.test(value.pubkey)) throw new VaultError('CORRUPT_METADATA');
      const candidate = Object.freeze({ handle: value.handle, pubkey: value.pubkey });
      if (refreshPubkey !== undefined && candidate.pubkey !== refreshPubkey) throw new VaultError('CORRUPT_METADATA');
      const candidates = kind === 'android' ? this.androidCandidates : kind === 'refresh' ? this.refreshCandidates : this.remoteCandidates;
      candidates.add(candidate);
      return candidate;
    });
  }
  cancelAction(): void { this.module.cancelNativeVaultAction(); }
  cancelRemotePreparation(): void { this.remotePreparation = null; this.cancelAction(); }
  isRemotePreparationHandoffPending(): boolean {
    const attempt = this.remotePreparation;
    if (!attempt) return false;
    try { return this.module.nativeRemotePreparationHandoffState(attempt.vaultId, attempt.revision, attempt.attemptId) === 'pending'; }
    catch { return false; }
  }
  signingHandoffState(source: NativeSigningSource): NativeSigningHandoffState {
    try {
      const value = this.module.nativeSigningHandoffState(source.kind, source.token);
      return value === 'pending' || value === 'resumed' ? value : null;
    } catch { return null; }
  }
  cancelRemoteConnection(candidate: NativeRemoteCandidate): void {
    if (this.remoteCandidates.delete(candidate)) this.module.cancelNativeRemoteConnection(candidate.handle);
  }
  cancelRemoteRefresh(candidate: NativeRemoteCandidate): void {
    if (this.refreshCandidates.delete(candidate)) this.module.cancelNativeRemoteRefresh(candidate.handle);
  }
  cancelAndroidSigner(candidate: NativeAndroidSignerCandidate): void {
    if (this.androidCandidates.delete(candidate)) this.module.cancelNativeAndroidSigner(candidate.handle);
  }
  commitRemoteRefresh(candidate: NativeRemoteCandidate): Promise<VaultSnapshot> {
    return this.changeMethod(candidate.pubkey, async before => {
      if (!this.refreshCandidates.delete(candidate)) denied();
      const raw = await this.module.commitNativeRemoteRefreshAsync(candidate.handle, before.vaultId, before.revision);
      if (captureNativeVaultSnapshot(raw).revision !== before.revision + 1) throw new VaultError('CORRUPT_METADATA');
      return raw;
    });
  }
  commitRemoteConnection(candidate: NativeRemoteCandidate): Promise<VaultSnapshot> {
    return this.commitSignerConnection(candidate, 'nip46');
  }
  commitAndroidSigner(candidate: NativeAndroidSignerCandidate): Promise<VaultSnapshot> {
    return this.commitSignerConnection(candidate, 'nip55');
  }
  private commitSignerConnection(candidate: NativeRemoteCandidate, kind: 'nip46' | 'nip55'): Promise<VaultSnapshot> {
    return this.operation(async () => {
      if (!(kind === 'nip46' ? this.remoteCandidates : this.androidCandidates).delete(candidate)) denied();
      const before = this.getSnapshot();
      const raw = kind === 'nip46'
        ? await this.module.commitNativeRemoteConnectionAsync(candidate.handle, before.vaultId, before.revision)
        : await this.module.commitNativeAndroidSignerAsync(candidate.handle, before.vaultId, before.revision);
      const next = this.accept(raw, before);
      const existed = before.identities.some(identity => identity.pubkey === candidate.pubkey);
      if (next.selectedPubkey !== candidate.pubkey || next.revision !== before.revision + 1 ||
          next.identities.length !== before.identities.length + (existed ? 0 : 1) ||
          before.identities.some(identity => JSON.stringify(next.identities.find(item => item.pubkey === identity.pubkey)) !== JSON.stringify(identity)) ||
          (!existed && next.identities.find(identity => identity.pubkey === candidate.pubkey)?.origin !== 'connected')) {
        throw new VaultError('CORRUPT_METADATA');
      }
      return next;
    });
  }
  private changeMethod(pubkey: string, mutate: (before: VaultSnapshot) => Promise<string>): Promise<VaultSnapshot> {
    return this.operation(async () => {
      const before = this.getSnapshot();
      if (pubkey !== before.selectedPubkey) denied();
      const next = this.accept(await mutate(before), before);
      if (next.selectedPubkey !== before.selectedPubkey || next.revision > before.revision + 1 ||
          JSON.stringify(next.identities) !== JSON.stringify(before.identities)) throw new VaultError('CORRUPT_METADATA');
      return next;
    });
  }
  selectSigningMethod(pubkey: string, method: SigningMethodKind): Promise<VaultSnapshot> {
    if (method !== 'local' && method !== 'nip46' && method !== 'nip55') return Promise.reject(new VaultError('SIGNER_UNSUPPORTED'));
    return this.changeMethod(pubkey, before => this.module.selectNativeSigningMethodAsync(pubkey, method, before.vaultId, before.revision));
  }
  disconnectSigningMethod(pubkey: string, method: 'nip46' | 'nip55'): Promise<VaultSnapshot> {
    if (method !== 'nip46' && method !== 'nip55') return Promise.reject(new VaultError('SIGNER_UNSUPPORTED'));
    return this.changeMethod(pubkey, before => this.module.disconnectNativeSigningMethodAsync(pubkey, method, before.vaultId, before.revision));
  }
  deleteLocalKey(pubkey: string): Promise<VaultSnapshot> {
    return this.changeMethod(pubkey, before => this.module.deleteNativeLocalKeyAsync(pubkey, before.vaultId, before.revision));
  }
  deleteIdentity(pubkey: string, assertActive?: () => void): Promise<VaultSnapshot> {
    return this.operation(async () => {
      const before = this.getSnapshot();
      assertActive?.();
      if (pubkey === before.selectedPubkey) throw new VaultError('DELETE_SELECTED');
      if (!before.identities.some(identity=>identity.pubkey===pubkey)) throw new VaultError('NOT_FOUND');
      // Mark cleanup before native confirmation. If deletion is declined, the verified account stays present.
      await this.erasedData?.prepare(before.vaultId,pubkey);
      assertActive?.();
      const raw = await this.module.deleteNativeIdentityAsync(pubkey, before.vaultId, before.revision);
      const next = this.accept(raw, before);
      await this.erasedData?.reconcile(next, false);
      assertActive?.();
      return next;
    });
  }
  bookmarkCryptography() {
    const crypt = (operation: NativeVaultModule['decryptNativeBookmarksAsync'], user: string, raw: string, assertActive: () => void) =>
      this.operation(async () => {
        const before = this.getSnapshot();
        assertActive();
        if (!operation || user !== before.selectedPubkey) denied();
        const result = await operation.call(this.module, user, raw, before.vaultId, before.revision);
        assertActive();
        if (this.getSnapshot() !== before || typeof result !== 'string' || result.length > 65_536) denied();
        return result;
      }, true);
    return Object.freeze({
      supported: async (user: string) => !!this.module.decryptNativeBookmarksAsync && !!this.module.encryptNativeBookmarksAsync &&
        user === this.getSnapshot().selectedPubkey && (await this.getSigningMethods(user)).selectedMethod === 'local',
      decrypt: (user: string, event: unknown, assertActive: () => void) =>
        crypt(this.module.decryptNativeBookmarksAsync, user, JSON.stringify(event), assertActive),
      encrypt: (user: string, tags: readonly (readonly string[])[], assertActive: () => void) =>
        crypt(this.module.encryptNativeBookmarksAsync, user, JSON.stringify(tags), assertActive),
    });
  }
  directMessageCryptography() {
    const selected = (user: string, transform: (vaultId: string, revision: number) => Promise<string> | undefined, active: () => void) =>
      this.operation(async () => {
        const before = this.getSnapshot();
        active();
        if (user !== before.selectedPubkey) denied();
        const value = await transform(before.vaultId, before.revision);
        active();
        if (this.getSnapshot() !== before || typeof value !== 'string' || value.length > 25_000) denied();
        return value;
      }, true);
    return Object.freeze({
      supported: async (user: string) => !!this.module.encryptNativeDirectMessageAsync && !!this.module.decryptNativeDirectMessageAsync &&
        user === this.getSnapshot().selectedPubkey && (await this.getSigningMethods(user)).selectedMethod === 'local',
      encrypt: (user: string, recipient: string, plaintext: string, scheme: 'nip04' | 'nip44', active: () => void) =>
        selected(user, (id, revision) => this.module.encryptNativeDirectMessageAsync?.(user, recipient, plaintext, scheme === 'nip04', id, revision), active),
      decrypt: (user: string, event: unknown, active: () => void) =>
        selected(user, (id, revision) => this.module.decryptNativeDirectMessageAsync?.(user, JSON.stringify(event), id, revision), active),
    });
  }
  async signApprovedDirectMessage(snapshot: EventSnapshot, authority: EffectAuthority): Promise<VerifiedSignedEvent> {
    authority.assertActive();
    if (snapshot.event.kind !== 4 || authority.nativeSource?.kind !== 'approval' ||
        (await this.getSigningMethods(snapshot.selectedPubkey)).selectedMethod !== 'local') denied();
    authority.assertActive();
    return this.sign(snapshot, authority, ['approval']);
  }
  signApproved(snapshot: EventSnapshot, authority: EffectAuthority): Promise<VerifiedSignedEvent> {
    if (deniedNappletPublication(snapshot.event.kind, snapshot.event.content) ||
        !['approval', 'fixture-manifest'].includes(authority.nativeSource?.kind ?? '')) return Promise.reject(new VaultError('AUTHORIZATION_DENIED'));
    return this.sign(snapshot, authority, ['approval', 'fixture-manifest']);
  }
  signApprovedBookmarks(snapshot: EventSnapshot, authority: EffectAuthority): Promise<VerifiedSignedEvent> {
    if ((snapshot.event.kind !== 10003 && !MEMBER_LISTS.some(list => list.kind === snapshot.event.kind)) || authority.nativeSource?.kind !== 'approval') return Promise.reject(new VaultError('AUTHORIZATION_DENIED'));
    return this.sign(snapshot, authority, ['approval']);
  }
  signApprovedUpload(snapshot: UploadSnapshot, authority: EffectAuthority): Promise<VerifiedSignedEvent> {
    if (!['upload', 'fixture-upload'].includes(authority.nativeSource?.kind ?? '')) return Promise.reject(new VaultError('AUTHORIZATION_DENIED'));
    return this.sign(uploadSigningSnapshot(snapshot), authority, ['upload', 'fixture-upload']);
  }
  private async sign(snapshot: EventSnapshot, authority: EffectAuthority, allowed: readonly NativeSigningSource['kind'][]): Promise<VerifiedSignedEvent> {
    const before = this.getSnapshot(), provided = authority.nativeSource;
    const source = provided ? Object.freeze({ kind: provided.kind, token: provided.token }) : null;
    if (!source || !allowed.includes(source.kind) || typeof source.token !== 'string' || source.token.length < 1 || source.token.length > 128 || this.usedAuthorities.has(authority) || snapshot.selectedPubkey !== before.selectedPubkey || authority.signal.aborted) denied();
    authority.assertActive(); this.activate(); this.usedAuthorities.add(authority);
    const cancel = () => {
      try { this.module.cancelNativeSigning(source.kind, source.token); } catch { /* Native owner lifetime independently revokes work. */ }
    };
    authority.signal.addEventListener('abort', cancel, { once: true });
    try {
      const unsigned = { ...snapshot.event, pubkey: before.selectedPubkey };
      const raw = await this.module.reviewAndSignNativeEventAsync(source.kind, source.token, JSON.stringify(unsigned), before.vaultId, before.revision,
        authority.review ? JSON.stringify(authority.review) : null);
      try {
        await authority.awaitForeground?.();
        authority.assertActive();
      } catch { throw new VaultError('SIGNER_UNCERTAIN'); }
      if (authority.signal.aborted || this.snapshot !== before) throw new VaultError('SIGNER_UNCERTAIN');
      try { return validateSignedEvent(snapshot, parse(raw, 2 * 1024 * 1024 + 1024)); }
      catch { throw new VaultError('SIGNER_RESPONSE_INVALID'); }
    } catch (error) { throw nativeError(error); }
    finally { authority.signal.removeEventListener('abort', cancel); }
  }
}
