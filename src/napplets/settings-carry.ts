import type {ConfigRecord, ConfigStore} from '../presentation/config-store.ts';
import type {ShellDatabase} from '../storage/database.ts';
import {inTurn} from '../storage/erase.ts';
import type {NappletDescriptor} from '../shell/workspace.ts';
import {ShellStorageError, type TrustedApp} from '../storage/ports.ts';
import type {VerifiedNappletManifest} from './verified-artifact.ts';

/** The napplet settings an update replaces. Secrets are listed by their stored path, never by value. */
export type SettingsOffer = Readonly<{secrets: readonly string[]}> | 'unreadable';
/** Ordinary settings always follow an update. Only the listed secrets go with them. */
export type SettingsCarry = Readonly<{secrets: readonly string[]}>;

const usesSettings = ({requiredDomains, optionalDomains}: VerifiedNappletManifest) =>
  requiredDomains.includes('config') || optionalDomains.includes('config');
const at = (owner: TrustedApp, version: string) => ({user: owner.user, publisher: owner.publisher, appId: owner.appId,
  assertActive: owner.assertActive, version, instanceId: 'settings-carry'});

export async function settingsOffer(store: ConfigStore | undefined, owner: TrustedApp,
  previous: VerifiedNappletManifest, next: VerifiedNappletManifest): Promise<SettingsOffer | undefined> {
  if (!store || previous.aggregateHash === next.aggregateHash || !usesSettings(previous)) return undefined;
  let record: ConfigRecord;
  try { record = await store.read(at(owner, previous.aggregateHash)); }
  catch (error) {
    owner.assertActive();
    // Damaged settings must not block an update that may fix them. The review says they stay behind.
    if (error instanceof ShellStorageError && ['CORRUPT_STORAGE', 'STORAGE_FAILURE'].includes(error.code)) return 'unreadable';
    throw error;
  }
  const secrets = Object.keys(record.secrets);
  return secrets.length || Object.keys(record.ordinary).length ? {secrets} : undefined;
}

/** Deletes settings of versions the update left behind. What cannot be deleted now is tried again after the next update. */
async function dropOldSettings(store: ConfigStore, database: Pick<ShellDatabase, 'bindSavedData'>, owner: TrustedApp, keep: ReadonlySet<string>) {
  const {port, revoke} = database.bindSavedData(owner);
  try {
    const old = (await port.versions(owner)).filter(item => !keep.has(item.version));
    await inTurn(old, item => store.clear(at(owner, item.version)));
    await port.forget(old);
  } catch { /* The update is already installed. */ } finally { revoke(); }
}

/** Copies settings before the install commits and deletes the replaced version's copy after it.
 * A failed install puts the new version's own settings back. */
export async function installWithSettings({store, database, carry, from, user, next, assertActive}: Readonly<{
  database: Pick<ShellDatabase, 'bindSavedData'>; store: ConfigStore | undefined; carry: SettingsCarry | undefined; from: string; user: string; next: NappletDescriptor; assertActive(): void;
}>, install: () => Promise<void>): Promise<void> {
  const target = next.version;
  if (!store || from === target) return install();
  const owner: TrustedApp = {user, publisher: next.publisher, appId: next.appId, assertActive};
  // The person's decision is checked before the commit. Cleaning up must still finish if the identity changes after it.
  const cleanup = {...owner, assertActive() {}};
  if (!carry) {
    await install();
    // The current settings were empty or unreadable. An unreadable record stays until the next update.
    return dropOldSettings(store, database, cleanup, new Set([from, target]));
  }
  const current = await store.read(at(owner, from));
  const secrets = Object.fromEntries(carry.secrets.flatMap(path => Object.hasOwn(current.secrets, path) ? [[path, current.secrets[path]!]] : []));
  let before: ConfigRecord | undefined, installing = false;
  try {
    await store.change(at(owner, target), own => {
      before = own;
      return {format: 1, ordinary: current.ordinary, secrets: {...own.secrets, ...secrets}};
    });
    installing = true;
    await install();
  } catch (error) {
    // An install with an unknown outcome may have succeeded, so both copies stay.
    const unknown = installing && error instanceof ShellStorageError && error.code === 'STORAGE_INDETERMINATE';
    const own = before;
    if (own && !unknown) await store.change(at(cleanup, target), () => own).catch(() => undefined);
    throw error;
  }
  await dropOldSettings(store, database, cleanup, new Set([target]));
}
