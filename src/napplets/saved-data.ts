import type {ConfigStore} from '../presentation/config-store.ts';
import type {RoutingNativePort} from '../routing/routing-port.ts';
import type {IdentityTransition} from '../security/identity-transition.ts';
import {captureSettingsOwner} from '../shell/settings-owner.ts';
import {builtInSettings, builtInTitle, storedPublisher} from '../shell/fixtures.ts';
import type {NappletDescriptor} from '../shell/workspace.ts';
import type {ShellDatabase} from '../storage/database.ts';
import {inTurn, type IdentityRows} from '../storage/erase.ts';
import {ShellStorageError, type RequestOptions, type TrustedUser} from '../storage/ports.ts';
import type {SavedApp, SavedVersion} from '../storage/saved-data.ts';
import {publishedAppLabel} from './published-identity.ts';

type Stores = Readonly<{database: Pick<ShellDatabase, 'bindSavedData' | 'bindWorkspace' | 'eraseUser'>; settings: ConfigStore}>;
export type SavedNapplet = SavedApp & Readonly<{title: string; bytes: number; openCards: number; builtIn: boolean}>;
export interface SavedDataService {
  list(options?: RequestOptions): Promise<readonly SavedNapplet[]>;
  /** Permanently deletes the napplet's saved data, files and settings. Its permissions and shortcut stay. */
  remove(napplet: SavedApp, options?: RequestOptions): Promise<readonly SavedNapplet[]>;
}

const scopeOf = (owner: TrustedUser, {publisher, appId, version}: SavedVersion) =>
  ({user: owner.user, assertActive: owner.assertActive, publisher, appId, version, instanceId: 'saved-data'});
const clearSettings = (settings: ConfigStore, owner: TrustedUser, versions: readonly SavedVersion[]) =>
  inTurn(versions, version => settings.clear(scopeOf(owner, version)));

async function hasSettings(settings: ConfigStore, owner: TrustedUser, versions: readonly SavedVersion[]) {
  let found = false;
  await inTurn(versions, async version => {
    if (found) return;
    try {
      const {ordinary, secrets} = await settings.read(scopeOf(owner, version));
      found = Object.keys(ordinary).length + Object.keys(secrets).length > 0;
    } catch {
      owner.assertActive();
      // An unreadable record still takes up space and can be removed.
      found = true;
    }
  });
  return found;
}

export function createSavedDataService({database, settings, identity, native}: Stores & Readonly<{
  identity: Pick<IdentityTransition, 'sessionAuthority' | 'getSnapshot'>; native: Pick<RoutingNativePort, 'state'>;
}>): SavedDataService {
  const workspace = () => identity.getSnapshot().session.workspace.getSnapshot().workspace;
  const same = (app: SavedApp) => (item: NappletDescriptor) => storedPublisher(item) === app.publisher && item.appId === app.appId;
  async function list(owner: TrustedUser) {
    const binding = database.bindSavedData(owner);
    try {
      const apps = await binding.port.apps(), rows: SavedNapplet[] = [];
      await inTurn(apps, async app => {
        if (!app.bytes && !await hasSettings(settings, owner, await binding.port.versions(app))) return;
        const {sessions, pins = [], closed = []} = workspace(), cards = sessions.filter(same(app));
        const known = cards[0] ?? [...pins, ...closed].find(same(app)), ours = builtInTitle(app.publisher, app.appId);
        rows.push(Object.freeze({...app, title: ours ?? known?.title ?? publishedAppLabel(app.appId), openCards: cards.length, builtIn: ours !== undefined}));
      });
      owner.assertActive();
      return Object.freeze(rows);
    } finally { binding.revoke(); }
  }
  return Object.freeze({
    list: async (options?: RequestOptions) => list(captureSettingsOwner(identity, native, options)),
    async remove(napplet: SavedApp, options?: RequestOptions) {
      const captured = captureSettingsOwner(identity, native, options);
      // A running card would write its data straight back.
      const owner = Object.freeze({user: captured.user, assertActive() {
        captured.assertActive();
        if (workspace().sessions.some(same(napplet))) throw new ShellStorageError('BUSY');
      }});
      owner.assertActive();
      const binding = database.bindSavedData(owner);
      try {
        // Settings go first. If this stops early, the database still lists what is left to remove.
        await clearSettings(settings, owner, await binding.port.versions(napplet));
        await binding.port.remove(napplet);
      } finally { binding.revoke(); }
      return list(captured);
    },
  });
}

/** Deletes everything napplets saved for an identity that has left the vault. Safe to repeat after an interruption. */
export function createIdentityDataEraser({database, settings, others, caches}: Stores & Readonly<{others: readonly (IdentityRows | null)[]; caches: readonly IdentityRows[]}>) {
  return async (user: string): Promise<void> => {
    const owner: TrustedUser = {user, assertActive() {}};
    const stores = others.filter(store => store !== null);
    if (stores.length !== others.length) throw new ShellStorageError('STORAGE_FAILURE');
    const data = database.bindSavedData(owner), saved = database.bindWorkspace(owner);
    try {
      const versions = await data.port.versions();
      // Napplets last opened by an older app version are listed only in the workspace.
      const record = await saved.port.load().catch(error => {
        if (error instanceof ShellStorageError && error.code === 'CORRUPT_STORAGE') return null;
        throw error;
      });
      const published = [...record?.snapshot.sessions ?? [], ...record?.snapshot.pins ?? [], ...record?.snapshot.closed ?? []].filter(item => item.source === 'published');
      await clearSettings(settings, owner, [...versions, ...published, ...builtInSettings]);
      await inTurn(stores, store => store.eraseUser(user));
      // The database goes after the settings because it records which ones exist.
      await database.eraseUser(user);
      // A damaged cache must not keep any of the data above. The recorded deletion still waits for it.
      await inTurn(caches, cache => cache.eraseUser(user));
    } finally { data.revoke(); saved.revoke(); }
  };
}
