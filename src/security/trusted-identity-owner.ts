import {packagedEntries} from '../napplets/packaged-entries';
import {bindNeighborUpdates} from '../neighbor/update-runtime';
import {neighborUploads} from '../neighbor/upload-native';
import {getNeighborCatalog} from '../neighbor/catalog-native';
import {neighborLink} from '../neighbor/native';
import { developerToolsEnabled } from '../config/build-info';
import { createLaunchReviewMedia, type LaunchReviewMedia } from '../napplets/launch-review-media';
import { createPublicPreferenceImport } from '../routing/public-preference-import';
import {withCvmRelayDefaults} from '../cvm/cvm-relay-defaults';
import {CvmService} from '../cvm/cvm-service';
import {loadCvmNativePort} from '../cvm/cvm-native-loader';
import { ReviewSlot } from '../shell/review-slot';
import { createNappletLinkBroker } from '../links/napplet-link-broker';
import {createNativeFixturePublisher} from '../fixture-release/native-publisher';
import type {FixturePublisher} from '../fixture-release/publisher';
import type {DurableDelivery} from '../outbox/durable-delivery';
import {openOwnerDelivery} from '../outbox/delivery-owner';
import {bindOfflineSaves, type OfflineSavePort, type OfflineSaves} from '../runtime/offline-saves';
import {loadNativeOutboxSubscriptions} from '../outbox/native-subscription-port';
import {openOutboxRelayListCache} from '../outbox/relay-list-cache';
import {loadNativeOutboxReadService} from '../outbox/native-read-port';
import {publishedArtifactRows} from '../napplets/published-artifact-cache';
import {updateHistoryRows} from '../napplets/update-history';
import {createIdentityDataEraser, createSavedDataService, type SavedDataService} from '../napplets/saved-data';
import {createIdentityErasure} from './identity-erasure';
import {createNotificationSettings, type NotificationSettingsService} from '../presentation/notify-settings';
import {ConfigBroker} from '../presentation/config-broker';
import {openNativeConfigStore} from '../presentation/config-store-native';
import {NotifyBroker} from '../presentation/notify-broker';
import {openNotifyPermissions, type NotifyPermissions} from '../presentation/notify-permissions';
import { createRoutingSettings, type RoutingSettingsService } from '../routing/routing-settings';
import {openRoutingCatalog, type RoutingCatalog} from '../routing/routing-catalog';
import {RoutingBroker} from '../routing/routing-broker';
import {RoutingReviewService} from '../routing/routing-review';
import {createRoutingTargets} from '../routing/routing-targets';
import {loadRoutingNativePort} from '../routing/routing-native';
import {bindRoutingOwner, type NativeRoutingOwner} from '../routing/routing-owner';
import {bindLinkOwner, type NativeLinkOwner} from '../links/link-owner';
import {openIdentityListAccess, type IdentityListAccess} from '../identity/identity-permissions';
import {bindMessageAccessOwner} from '../identity/message-access-owner';
import {loadIdentityListNativePolicy} from '../identity/identity-permissions-native';
import { openIdentityCache } from '../identity/identity-cache';
import {createProfileAvatarReader} from '../identity/profile-avatar-image';
import {bindLaunchIconOwner} from '../napplets/launch-icon-owner';
import type {ReadSavedProfile} from '../identity/identity-service';
import {bindProfileAvatarOwner, createProfileAvatarStore, type ProfileAvatarStore} from '../identity/profile-avatar';
import {createNativePublishedHttpsFetch,type NativePublishedHttpsPort} from '../napplets/native-published-https';
import {createDirectReceiver} from '../relay/direct-receive';
import {createDirectPublications} from '../relay/direct-publication';
import {createHardBlocks, reconcileHardBlocks, type HardBlocks} from '../identity/hard-blocks';
import {createZapReceiptReader} from '../identity/zap-receipts';
import {createBookmarkMutations} from '../lists/bookmark-mutation';
import { createIdentityDataService } from '../identity/identity-service';
import {createShellUserIdentity,type NativeShellUserPort} from '../identity/shell-user';
import { requireNativeModule } from 'expo';
import { digest, CryptoDigestAlgorithm } from 'expo-crypto';
import { UploadService } from '../uploads/upload-service';
import { loadNativeUploadPort } from '../uploads/native-upload-port';
import { openNativeUploadSettings, type NativeUploadSettings, type UploadConfigurationModule } from '../uploads/upload-settings-native';
import { loadNativeResourceHost } from '../resources/native-resource-port';
import { openNativeResourceSettings, type NativeResourceSettings } from '../resources/resource-settings-native';
import { FeedNotices } from '../network/feed-notices';
import {loadNativeRelaySubscriptions} from '../network/native-relay-subscription-port';
import { ApprovalService } from './approval-service';
import { createApprovalOwner, createUploadOwner } from './approval-owner';
import { loadNativeApprovalPort } from '../runtime/native-approval-port';
import { loadNativeRelayQuery } from '../network/native-relay-query-port';
import { openNativeRelaySettings, type NativeRelaySettings } from '../network/relay-settings-native';
import { Alert, Platform } from 'react-native';
import { MAX_LOADED_VIEWS } from '../shell/workspace-activity';
import {bindAuthorityEvents, type NativeAuthoritySource} from '../runtime/authority-events';
import { createRuntimeOwner, type RuntimeOwner } from '../runtime/runtime-owner';
import { loadNativeCapabilityPort } from '../runtime/native-capability-port';
import { loadNativePublishedArtifactSource } from '../napplets/native-published-source-port';
import { loadNativePublishedTransferPort } from '../napplets/native-transfer-port';
import * as SQLite from 'expo-sqlite';
import {SQLiteStorage} from 'expo-sqlite/kv-store';
import {createBackupReminders, type BackupReminders} from '../identity/backup-reminders';
import {createLocalKeyNames, type LocalKeyNames} from '../identity/local-key-names';
import { createNativeIdentityActions, type IdentitySettingsActions } from './native-identity-actions';
import type { NativeVaultModule } from './native-vault-contract';
import { VaultError } from './identity-vault-model';
import { IdentityDeviceRequired } from './identity-device-required';
import { NativeIdentityVault, type IdentityRecovery, type IdentitySetup } from './native-identity-vault';
import { formatNpub } from './public-identity';
import { openShellDatabase } from '../storage/database';
import { IdentityTransition } from './identity-transition';
import { initialWorkspaceForBuild } from '../shell/initial-workspace';
import { assertWorkspaceAvailability } from '../shell/fixtures';

async function selectedSigner(vault: NativeIdentityVault, user: string, active?: () => void) {
  active?.();
  const methods = await vault.getSigningMethods(user);
  active?.();
  return methods.selectedMethod !== null;
}

export interface TrustedIdentityOwner {
  readonly feedNotices?: FeedNotices;
  readonly keyNames?: LocalKeyNames;
  readonly backupReminders?: BackupReminders;
  readonly profileAvatar?: ProfileAvatarStore;
  readonly readSavedProfile?: ReadSavedProfile;
  readonly launchReviewMedia?: LaunchReviewMedia;
  readonly notify?: NotifyBroker;
  readonly notificationSettings?: NotificationSettingsService;
  readonly savedData?: SavedDataService;
  readonly config?: ConfigBroker;
  readonly cvm?: CvmService;
  readonly routing?: Readonly<{broker: RoutingBroker; catalog: RoutingCatalog; reviews: RoutingReviewService; settings: RoutingSettingsService}>;
  readonly hardBlocks?: HardBlocks;
  readonly listAccess?: IdentityListAccess | null;
  readonly transition: IdentityTransition;
  readonly actions?: IdentitySettingsActions;
  readonly runtime?: RuntimeOwner;
  readonly approvals?: ApprovalService;
  readonly offlineSaves?: OfflineSaves | null;
  readonly uploads?: UploadService;
  readonly reviewSlot?: ReviewSlot;
  readonly fixturePublisher?: FixturePublisher;
  readonly uploadSettings?: NativeUploadSettings | null;
  readonly relaySettings: NativeRelaySettings | null;
  readonly resourceSettings: NativeResourceSettings | null;
  readonly formatNpub: typeof formatNpub;
}
export class WorkspaceStartupError extends Error {
  constructor() { super('Workspace could not be opened'); this.name = 'WorkspaceStartupError'; }
}
function reportCapacity(reason: 'cards' | 'views', openOverview: () => void): void {
  const message = reason === 'cards'
    ? 'All 64 cards are in use. Close a card in All napplets, then try again.'
    : `All ${MAX_LOADED_VIEWS} loaded napplets have unsaved work or are busy. Save your work or close a loaded card in All napplets, then try again.`;
  Alert.alert('Workspace is full', message,
    [{text: 'Cancel', style: 'cancel'}, {text: 'All napplets', onPress: openOverview}]);
}

function createPrivateServices(vault: NativeIdentityVault, queries: ReturnType<typeof loadNativeRelayQuery>,
  outbox: ReturnType<typeof loadNativeOutboxReadService>, listAccess: IdentityListAccess | null) {
  const bookmarkCryptography = vault.bookmarkCryptography();
  const bookmarks = createBookmarkMutations(queries, bookmarkCryptography);
  const directCryptography = vault.directMessageCryptography();
  const direct = createDirectPublications(directCryptography, outbox);
  const directReceiver = createDirectReceiver(directCryptography, listAccess ?? undefined);
  return {bookmarks, direct, directReceiver};
}

function createIdentityReaders(blockStorage: SQLiteStorage, transition: IdentityTransition,
  identityCache: Awaited<ReturnType<typeof openIdentityCache>>, queries: ReturnType<typeof loadNativeRelayQuery>,
  listAccess: IdentityListAccess | null, shellUser: ReturnType<typeof createShellUserIdentity>) {
  const https = requireNativeModule<NativePublishedHttpsPort>('HypergolicNappletHost');
  const hardBlocks = createHardBlocks(blockStorage, () => {
    const state = transition.getSnapshot();
    return state.phase === 'ready' ? state.session : null;
  });
  const identityData = createIdentityDataService(identityCache, queries, Date.now, listAccess ?? undefined, shellUser.publicKey,
    createZapReceiptReader(queries, createNativePublishedHttpsFetch(https)), hardBlocks);
  const readAvatar = createProfileAvatarReader(https);
  const profileAvatar = createProfileAvatarStore(identityData, readAvatar);
  const publishedSource = loadNativePublishedArtifactSource(developerToolsEnabled);
  const launchReviewMedia = createLaunchReviewMedia(identityData, readAvatar, publishedSource, SQLite);
  return {hardBlocks, identityData, readSavedProfile: identityData.readSavedProfile, profileAvatar, publishedSource, launchReviewMedia};
}

async function openOwnerListAccess(platform: 'android' | 'ios', transition: IdentityTransition): Promise<IdentityListAccess> {
  const access = await openIdentityListAccess(SQLite, platform, loadIdentityListNativePolicy(), () => {
    const state = transition.getSnapshot();
    return state.phase === 'ready' ? state.session.vault.selectedPubkey : '';
  });
  const release = bindMessageAccessOwner(transition, access);
  return Object.freeze({...access, close() { release(); return access.close(); }});
}

async function openOwnerTransition(vault: NativeIdentityVault, database: Awaited<ReturnType<typeof openShellDatabase>>, shellUser: ReturnType<typeof createShellUserIdentity>, reminders: BackupReminders): Promise<IdentityTransition> {
  const transition = await IdentityTransition.open({ vault, database, seed: initialWorkspaceForBuild, assertAvailable: assertWorkspaceAvailability,
    synchronizeShellUser:shellUser.synchronize });
  reminders.bind(() => {
    const {vault, epoch} = transition.getSnapshot().session;
    return {vault, signsLocally: shellUser.signsLocally(vault.selectedPubkey, epoch)};
  });
  return transition;
}

function bindNativeOwners(transition: IdentityTransition): () => void {
  const releases: (() => void)[] = [];
  const release = () => {for (const undo of releases.reverse()) undo();};
  try {
    releases.push(bindAuthorityEvents(transition, requireNativeModule<NativeAuthoritySource>('HypergolicNappletHost')));
    releases.push(bindRoutingOwner(transition, requireNativeModule<NativeRoutingOwner>('HypergolicNappletHost')));
    releases.push(bindLinkOwner(transition, requireNativeModule<NativeLinkOwner>('HypergolicNappletHost')));
    return release;
  } catch (error) {
    release();
    throw error;
  }
}

async function openOwnerWorkspace(vault: NativeIdentityVault, platform: 'android' | 'ios', blockStorage: SQLiteStorage, backupReminders: BackupReminders): Promise<{ savedData: SavedDataService; eraseIdentityData(user: string): Promise<void>; feedNotices: FeedNotices; cvm:CvmService; profileAvatar: ProfileAvatarStore; readSavedProfile: ReadSavedProfile; launchReviewMedia: LaunchReviewMedia; offlineSaves: OfflineSaves | null; notificationSettings: NotificationSettingsService; config: ConfigBroker; notify: NotifyBroker; routing: Readonly<{broker: RoutingBroker; catalog: RoutingCatalog; reviews: RoutingReviewService; settings: RoutingSettingsService}>; listAccess: IdentityListAccess | null; hardBlocks: HardBlocks; transition: IdentityTransition; runtime: RuntimeOwner; approvals: ApprovalService; relaySettings: NativeRelaySettings | null; resourceSettings: NativeResourceSettings | null; uploadSettings: NativeUploadSettings | null; uploads: UploadService; reviewSlot: ReviewSlot; fixturePublisher: FixturePublisher | undefined }> {
  const database = await openShellDatabase(SQLite, platform).catch(() => { throw new WorkspaceStartupError(); });
  let relaySettings: NativeRelaySettings | null = null;
  let resourceSettings: NativeResourceSettings | null = null;
  let uploadSettings: NativeUploadSettings | null = null;
  let listAccess: IdentityListAccess | null = null;
  let releaseIcons: (() => void) | null = null;
  let releaseAvatar: (() => void) | null = null;
  let releaseNativeOwners: (() => void) | null = null;
  let routingCatalog: RoutingCatalog | null = null;
  let routingBroker: RoutingBroker | null = null;
  let notifyPermissions: NotifyPermissions | null = null;
  let notifyBroker: NotifyBroker | null = null;
  let configBroker: ConfigBroker | null = null;
  let reviewSlot: ReviewSlot | null = null;
  let cvm:CvmService|null=null;
  let identityCache: Awaited<ReturnType<typeof openIdentityCache>> | null = null;
  let outboxCache: Awaited<ReturnType<typeof openOutboxRelayListCache>> | null = null;
  let delivery: Awaited<ReturnType<typeof openOwnerDelivery>> = null;
  let offlineSaves: OfflineSaves | null = null;
  try {
    try { relaySettings = await openNativeRelaySettings(SQLite, platform); } catch { relaySettings = null; }
    try { resourceSettings = await openNativeResourceSettings(SQLite); } catch { resourceSettings = null; }
    try { uploadSettings = await openNativeUploadSettings(SQLite, requireNativeModule<UploadConfigurationModule>('HypergolicNappletHost')); } catch { uploadSettings = null; }
    routingCatalog = await openRoutingCatalog(SQLite, platform);
    notifyPermissions = await openNotifyPermissions(SQLite, platform);
    identityCache = await openIdentityCache(SQLite, platform);
    outboxCache = await openOutboxRelayListCache(SQLite, platform);
    const outbox = loadNativeOutboxReadService(outboxCache, () => relaySettings?.getSettings() ?? {networkRelays: [], lookupRelays: []},(user, active) => selectedSigner(vault, user, active));
    const feedNotices = new FeedNotices();
    const queries = loadNativeRelayQuery(() => relaySettings?.getSettings().networkRelays ?? []);
    const shellUser = createShellUserIdentity(vault,requireNativeModule<NativeShellUserPort>('HypergolicNappletHost'));
    const transition = await openOwnerTransition(vault, database, shellUser, backupReminders);
    releaseNativeOwners = bindNativeOwners(transition);
    listAccess = await openOwnerListAccess(platform, transition).catch(() => null);
    let runtime: RuntimeOwner | null = null;
    try { delivery = await openOwnerDelivery(SQLite, platform, database, transition, shellUser); }
    catch { delivery = null; }
    const approvals = createWorkspaceApprovals(vault, transition, () => runtime, outbox, backupReminders, delivery ?? undefined);
    const {bookmarks, direct, directReceiver} = createPrivateServices(vault, queries, outbox, listAccess);
    const uploads=createWorkspaceUploads(vault,transition,()=>runtime);
    const capability = loadNativeCapabilityPort(), routingNative = loadRoutingNativePort(), settings = await openNativeConfigStore();
    const slot = reviewSlot = new ReviewSlot(approvals, uploads, () => {
      const state = transition.getSnapshot();
      return state.phase === 'ready' ? state.session.epoch : null;
    }, transition.subscribe, platform === 'ios' ? routingNative.setReviewGeneration : undefined);
    const cvmNative=loadCvmNativePort();
    if(relaySettings)relaySettings=withCvmRelayDefaults(relaySettings,cvmNative.configure);else cvmNative.configure([]);
    cvm=new CvmService(cvmNative.port);
    const reviews = new RoutingReviewService(slot);
    const nappletLinks = createNappletLinkBroker({ identity: transition, runtime: () => runtime, capability, native: routingNative, reviews, reportCapacity,
      beforeClose(id) { approvals.close(id); uploads.close(id); cvm?.close(id); slot.close(id); } });
    notifyBroker = new NotifyBroker(capability, routingNative, notifyPermissions);
    configBroker = new ConfigBroker(capability, routingNative, settings, slot);
    routingBroker = new RoutingBroker(capability, routingNative, routingCatalog, reviews, createRoutingTargets(transition, () => runtime, reviews, routingNative));
    const publicPreferences = createPublicPreferenceImport({identity:transition,native:routingNative,catalog:routingCatalog,broker:routingBroker,queries,
      relays:() => relaySettings?.getSettings().networkRelays ?? [],slot});
    const routing = Object.freeze({broker: routingBroker, catalog: routingCatalog, reviews, settings: createRoutingSettings(transition, routingNative, routingCatalog, routingBroker, publicPreferences, packagedEntries)});
    const {hardBlocks, identityData, readSavedProfile, profileAvatar, publishedSource, launchReviewMedia} = createIdentityReaders(
      blockStorage, transition, identityCache, queries, listAccess, shellUser);
    releaseIcons = bindLaunchIconOwner(transition, launchReviewMedia);
    releaseAvatar = bindProfileAvatarOwner(transition, profileAvatar);
    runtime = createRuntimeOwner(database, transition, capability, {
      approvals: { service: approvals, bookmarks, direct, directReceiver, destinations: () => relaySettings?.getSettings().networkRelays ?? [], canSign: user => selectedSigner(vault, user), closeReview: id => slot.close(id) },
      published: { sqlite: SQLite, settings, source: publishedSource, packaged: packagedEntries, backgroundSource: loadNativePublishedArtifactSource(false, 'background'), native: loadNativePublishedTransferPort(),
        readsMessages: napplet => listAccess?.readsMessages(napplet) ?? false,
        neighborUpdates:bindNeighborUpdates(transition,SQLite,launchReviewMedia),
        lookupRelays: () => relaySettings?.getSettings().lookupRelays ?? [],
        networkRelays: () => relaySettings?.getSettings().networkRelays ?? [] },
      queries, subscriptions: loadNativeRelaySubscriptions(() => relaySettings?.getSettings().networkRelays ?? [], feedNotices),
      resources: loadNativeResourceHost(() => resourceSettings?.servers() ?? [], queries), uploads, identityData, routing, notify: notifyBroker, config: configBroker,
      outbox: delivery ? {...outbox, confirmed: delivery.confirmed} : outbox, outboxStreams: loadNativeOutboxSubscriptions(outbox, feedNotices), nappletLinks, cvm });
    const fixturePublisher = developerToolsEnabled ? createNativeFixturePublisher(vault,transition) : undefined;
    offlineSaves = bindOfflineSaves(database, requireNativeModule<OfflineSavePort>('HypergolicNappletHost'));
    return { savedData: createSavedDataService({database, settings, identity: transition, native: routingNative}), eraseIdentityData: createIdentityDataEraser({database, settings, others: [listAccess, notifyPermissions, routingCatalog, ...delivery ? [delivery] : []], caches: [publishedArtifactRows(SQLite), updateHistoryRows(SQLite), identityCache, outboxCache]}), feedNotices, offlineSaves, cvm, profileAvatar, readSavedProfile, launchReviewMedia, fixturePublisher, notificationSettings: createNotificationSettings(transition, routingNative, notifyBroker), config: configBroker, notify: notifyBroker, routing, listAccess, hardBlocks, transition, approvals, relaySettings, resourceSettings, uploadSettings, uploads, reviewSlot, runtime };
  } catch {
    try { offlineSaves?.close(); } catch { /* Continue owner cleanup. */ }
    cvm?.dispose(); releaseIcons?.(); releaseAvatar?.(); releaseNativeOwners?.(); routingBroker?.stop(); notifyBroker?.stop(); configBroker?.stop(); reviewSlot?.dispose();
    const stores = [notifyPermissions, routingCatalog, listAccess, outboxCache, identityCache, delivery,
      uploadSettings, resourceSettings, relaySettings, database];
    // Each store owns its SQLite connection. A close failure must preserve the original startup error.
    await Promise.allSettled(stores.map(async store => store?.close()));
    throw new WorkspaceStartupError();
  }
}

function createWorkspaceApprovals(vault: NativeIdentityVault, transition: IdentityTransition, runtime: () => RuntimeOwner | null,
  outbox: ReturnType<typeof loadNativeOutboxReadService>, backupReminders: BackupReminders, delivery?: DurableDelivery) {
  const signsLocally = async (user: string) => (await vault.getSigningMethods(user)).selectedMethod === 'local';
  const port = loadNativeApprovalPort(signsLocally);
  const owner = createApprovalOwner(transition, (origin, domain) => {
    const current = runtime();
    if (!current) throw new Error('APPROVAL_DENIED');
    current.assertPublishedApproval(origin, domain);
  });
  return new ApprovalService(port, owner, {
    reviewsNatively: signsLocally,
    currentLists: outbox.currentLists,
    handoffState: source => vault.signingHandoffState(source),
    sign: (snapshot, execution, privateMode) => privateMode === 'direct' ? vault.signApprovedDirectMessage(snapshot, execution) :
      privateMode ? vault.signApprovedBookmarks(snapshot, execution) : vault.signApproved(snapshot, execution),
    published: pubkey => { void backupReminders.published(pubkey).catch(() => undefined); },
  }, outbox.publication, outbox.common, outbox.appData, delivery);
}

function createWorkspaceUploads(vault:NativeIdentityVault,transition:IdentityTransition,runtime:()=>RuntimeOwner|null){
  return new UploadService(loadNativeUploadPort(), createUploadOwner(transition, origin => {
      const current=runtime();if(!current)throw new Error('APPROVAL_DENIED');
      current.assertPublishedUpload(origin);
    }), {
      handoffState: source => vault.signingHandoffState(source),
      neighbor:neighborUploads(origin=>{
        const current=runtime();if(!current)throw new Error('APPROVAL_DENIED');
        current.assertPublishedUpload(origin,true);
      }),
      currentIdentity: () => transition.getSnapshot().phase === 'ready' ? transition.getSnapshot().session.vault.selectedPubkey : null,
      sha256: async bytes => Array.from(new Uint8Array(await digest(CryptoDigestAlgorithm.SHA256, bytes)), byte => byte.toString(16).padStart(2, '0')).join(''),
      nowSeconds: () => Math.floor(Date.now() / 1000),
      sign: (snapshot, execution) => vault.signApprovedUpload(snapshot, execution),
    });
}

/** Dynamically imported only after the native process claim succeeds. */
export async function openTrustedIdentityOwner(waitForVaultRetry?: () => Promise<void>, presentSetup?: (setup: IdentitySetup) => void,
  presentRecovery?: (recovery: IdentityRecovery) => void): Promise<TrustedIdentityOwner> {
  const platform = Platform.OS;
  if (platform !== 'android' && platform !== 'ios') throw new VaultError('STORAGE_FAILURE');
  const native = requireNativeModule<NativeVaultModule>('HypergolicSignerCore');
  if (native.activateNativeVault() !== true) throw new VaultError('STORAGE_FAILURE');
  const available = await native.isNativeVaultAvailableAsync();
  if (available === false && platform === 'ios') throw new IdentityDeviceRequired();
  if (available !== true) throw new VaultError('STORAGE_FAILURE');
  const nameStorage = new SQLiteStorage('hypergolic-local-key-names-v1.db');
  const keyNames = createLocalKeyNames(nameStorage);
  const reminderStorage = new SQLiteStorage('hypergolic-backup-reminders-v1.db');
  const backupReminders = createBackupReminders(reminderStorage);
  const blockStorage = new SQLiteStorage('hypergolic-hard-blocks-v1.db');
  const erasure = createIdentityErasure(getNeighborCatalog, neighborLink.deleteIdentity);
  const vault = new NativeIdentityVault(native, {
    prepare: erasure.prepare,
    reconcile: async (snapshot, restored) => {
      await erasure.reconcile(snapshot);
      // A display preference must never prevent reopening a healthy vault. Reconcile again on the next open.
      await keyNames.reconcile(snapshot, restored).catch(() => undefined);
      await backupReminders.reconcile(snapshot).catch(() => undefined);
      try { reconcileHardBlocks(blockStorage, snapshot, restored); } catch { /* Retry when the vault is reopened. */ }
    },
  });
  const actions = createNativeIdentityActions(vault, () => { void backupReminders.backedUp().catch(() => undefined); });
  try {
    await vault.open(waitForVaultRetry, presentSetup, presentRecovery);
    const {eraseIdentityData, ...workspace} = await openOwnerWorkspace(vault, platform, blockStorage, backupReminders);
    await erasure.start(vault.getSnapshot(), eraseIdentityData);
    return Object.freeze({ ...workspace, formatNpub, actions, keyNames, backupReminders });
  } catch (error) {
    await Promise.allSettled([nameStorage.closeAsync(), reminderStorage.closeAsync(), blockStorage.closeAsync()]);
    try { actions.dispose(); } catch { /* Native owner remains consumed. */ }
    throw error;
  }
}
