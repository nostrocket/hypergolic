import {createCatalogRead} from '../routing/catalog-read.ts';
import {createSessionDiagnostics} from './session-diagnostics.ts';
import {type NappletDiagnostics, type DiagnosticEntry} from './napplet-diagnostics.ts';
import {supportsWorkspaceJournalCheckpoint} from '../napplets/workspace-journal-checkpoint.ts';
import {createSessionCheckpoint, type SessionCheckpoint} from './session-checkpoint.ts';
import type {CvmService} from '../cvm/cvm-service';
import type {createOutboxSubscriptions} from '../outbox/subscriptions.ts';
import type { OutboxReadService } from '../outbox/read-service';
import type {ConfigBroker} from '../presentation/config-broker.ts';
import type { NotifyBroker } from '../presentation/notify-broker.ts';
import type { RoutingBroker } from '../routing/routing-broker.ts';
import type { RoutingCatalog, CatalogHandler } from '../routing/routing-catalog.ts';
import type { IdentityDataPort } from '../identity/identity-service.ts';
import type { UploadService } from '../uploads/upload-service.ts';
import type { ResourceHost } from '../resources/resource-broker.ts';
import {type NativeRelaySubscriptionPort} from './relay-subscription-broker.ts';
import {createRelaySubscriptions} from '../network/relay-subscriptions.ts';
import type { RelayQueryService } from '../network/native-relay-query';
import type { IdentityTransition } from '../security/identity-transition.ts';
import type { ShellDatabase } from '../storage/database.ts';
import { ShellStorageError } from '../storage/ports.ts';
import { conflictsWithPublishedRevision, samePublishedPin, type NappletDescriptor } from '../shell/workspace.ts';
import { bundledDescriptor, resolveBundledSession, type BundledVariant } from '../shell/fixtures.ts';
import {type NativeCapabilityPort} from './capability-broker.ts';
import type {ApprovalOrigin} from '../security/approval-service.ts';
import { identifier } from '../storage/codec.ts';
import {createPinUpdates} from '../napplets/pin-updates.ts';
import {captureUpdateTarget, watchHomeUpdate} from './update-target.ts';
import { createPublishedSessionCoordinator, type PreparedPublishedSession, type PublishedSessionDependencies, type PublishedUpdateProgress, type PublishedUpdateReview } from '../napplets/published-session.ts';
import type {ConsentReview, ReviewAnswer} from '../napplets/saved-data-offer.ts';
import {installWithSettings} from '../napplets/settings-carry.ts';
import type {SavedDataOffer} from '../storage/version-data.ts';
import type { NappletLinkBroker } from '../links/napplet-link-broker.ts';
import type { VerifiedNappletArtifact } from '../napplets/verified-artifact.ts';
import type { NativeRegistration } from './capability-protocol.ts';
import {capabilityReceiver, type ApprovalPorts} from './capability-receiver.ts';

export interface NativeCapabilityEvent { type: 'capability'; sessionId: string; generation: string; token: string; lane?: 'approval' | 'outbox-subscription' | 'subscription' | 'upload' | 'routing' | 'presentation' | 'configuration' | 'napplet-link' | 'cvm' | 'legacy-subscription' | 'legacy' | 'legacy-image' }
export interface RuntimeBinding { readonly configuration: string; receive(event: NativeCapabilityEvent): void; revoke(): void }
type PinnedStartup = ReturnType<NappletDiagnostics['pinnedStartup']>;
type PublishedCapabilities = Readonly<{requiredDomains: readonly string[]; optionalDomains: readonly string[]}>;
export interface PublishedRuntimeBinding {
  neighborBusy?(generation: string): void;
  describeAccess?(trace: NappletDiagnostics): void; hostFailed?(code: string, exit?: 'crashed' | 'terminated'): void; readonly publishedArtifact: string; readonly requestedDomains: PublishedCapabilities; readonly checkpoint: SessionCheckpoint | null;
  ready(generation: string): void; readyGeneration(): string | null; receive(event: NativeCapabilityEvent): void; assertApproval(origin: ApprovalOrigin,domain?:'outbox'|'common'): void; assertUpload(origin: ApprovalOrigin, requireNeighbor?:boolean): void; revoke(): void }
export interface RuntimeNativePort extends NativeCapabilityPort { checkpointAvailable?(generation: string, id: string, consume: boolean): boolean; newInstanceId(): string; subscriptions?: NativeRelaySubscriptionPort }
export interface RuntimeOwner {
  readonly pinUpdates?: ReturnType<typeof createPinUpdates>;
  diagnostics?(session: NappletDescriptor, enabled?: boolean): DiagnosticEntry[] | null;
  recordNavigationKeyboard?(sessionId: string, visible: boolean): void;
  canSuspend(session: NappletDescriptor): boolean;
  trySuspend(session: NappletDescriptor): boolean;
  publishedCapabilities(session: NappletDescriptor): PublishedCapabilities | null;
  resolveNappletLink(link: string, signal: AbortSignal, active: () => void, networkReadGranted?: boolean, waiting?: (value: boolean) => void): Promise<VerifiedNappletArtifact>;
  prepareNappletLink(artifact: VerifiedNappletArtifact, signal: AbortSignal, assertActive: () => void,
    reviewLaunch: (changesAccess: boolean, legacyReadOnlyAvailable?: boolean, savedData?: SavedDataOffer) => Promise<ReviewAnswer | 'legacy-read-only-v1'>, existing?: NappletDescriptor): Promise<NappletDescriptor>;
  publishedReadyGeneration(session: NappletDescriptor): string | null;
  open(session: NappletDescriptor): RuntimeBinding;
  descriptor(variant: Exclude<BundledVariant, 'ux-lab'>, number: number): NappletDescriptor;
  openPublishedLink(link: string, signal: AbortSignal, review: ConsentReview, packagedEventId?: string, waiting?: (value:boolean)=>void): Promise<NappletDescriptor>;
  nearbyUpdateAvailable?(session:NappletDescriptor):Promise<string|undefined>;
  prepareLinkUpdate(session: NappletDescriptor, artifact: VerifiedNappletArtifact, signal: AbortSignal, active: () => void,
    reviewUpdate: (request: PublishedUpdateReview) => Promise<ReviewAnswer>,
    reviewConsent: ConsentReview, networkReadGranted?: boolean): Promise<NappletDescriptor | null>;
  preparePublishedUpdate(session: NappletDescriptor, signal: AbortSignal,
    reviewUpdate: (request: PublishedUpdateReview) => Promise<ReviewAnswer>,
    reviewConsent: ConsentReview, nearbyOnly?: boolean, source?: 'home' | 'discover',
    expectedEventId?: string, progress?: PublishedUpdateProgress): Promise<NappletDescriptor | null>;
  openPublished(session: NappletDescriptor, signal: AbortSignal, review: ConsentReview, waiting?: (value:boolean)=>void): Promise<PublishedRuntimeBinding>;
  prepareInstalled(handler: CatalogHandler, signal: AbortSignal, review: ConsentReview): Promise<NappletDescriptor>;
  commitPublishedUpdate(previous: NappletDescriptor, next: NappletDescriptor, assertActive: () => void): Promise<void>;
  discardPublished(sessionId: string): void;
  revokeAllPublished(): void;
  assertPublishedApproval(origin: ApprovalOrigin,domain?:'outbox'|'common'): void;
  assertPublishedUpload(origin: ApprovalOrigin, requireNeighbor?:boolean): void;
}

function configurationUser(ready: PreparedPublishedSession): string {
  const host: unknown = JSON.parse(ready.hostInput);
  if (!host || typeof host !== 'object' || !('configuration' in host) || typeof host.configuration !== 'string') throw new ShellStorageError('REVOKED');
  const configuration: unknown = JSON.parse(host.configuration);
  if (!configuration || typeof configuration !== 'object' || !('user' in configuration) || typeof configuration.user !== 'string' || !/^[0-9a-f]{64}$/.test(configuration.user)) throw new ShellStorageError('REVOKED');
  return configuration.user;
}

/** The process-owned database and identity authority remain outside React/WebView props. */
export function createRuntimeOwner(database: ShellDatabase,
  identity: Pick<IdentityTransition, 'getSnapshot' | 'sessionAuthority'>, native: RuntimeNativePort,
  approvals?: ApprovalPorts,
  published?: Omit<PublishedSessionDependencies, 'identity' | 'database' | 'newInstanceId'>, queries?: RelayQueryService, subscriptions?: ReturnType<typeof createRelaySubscriptions>, resources?: ResourceHost, uploads?: UploadService, identityData?: IdentityDataPort, routing?: Readonly<{broker: RoutingBroker; catalog: RoutingCatalog}>, notify?: NotifyBroker, config?: ConfigBroker, outbox?: OutboxReadService, outboxStreams?:ReturnType<typeof createOutboxSubscriptions>, nappletLinks?: NappletLinkBroker,cvm?:CvmService): RuntimeOwner {
  const coordinator = published ? createPublishedSessionCoordinator({
    ...published, identity, database, currentWorkspace: () => identity.getSnapshot().session.workspace.getSnapshot().workspace, newInstanceId: () => native.newInstanceId(),
  }) : null;
  const readCatalog = routing && coordinator ? createCatalogRead(routing.catalog, coordinator.cachedCatalogEntry,
    handler => !conflictsWithPublishedRevision(identity.getSnapshot().session.workspace.getSnapshot().workspace, handler)) : undefined;
  // A checkpoint is restored only after this owner actually reclaimed its exact card.
  const suspended = new Map<string, {session: NappletDescriptor; user: string; epoch: number; id: string; editing?: boolean}>();
  const diagnosticSessions = createSessionDiagnostics();
  const prepared = new Map<string, PreparedPublishedSession>();
  const running = new Map<string, PublishedRuntimeBinding>();
  const closeCapabilityReviews = (id: string) => {
    approvals?.service.close(id); uploads?.close(id); cvm?.close(id); approvals?.closeReview?.(id);
  };
  const updating = new Set<string>();
  const pinUpdates = published ? createPinUpdates({...published,identity}) : undefined;
  const updateSources = new WeakMap<PreparedPublishedSession, ReturnType<typeof captureUpdateTarget>>();
  const prepareUpdate = async (session: NappletDescriptor, signal: AbortSignal, review: (request: PublishedUpdateReview) => Promise<ReviewAnswer>,
      consent: ConsentReview, options: {
        nearbyOnly?: boolean; requirePin?: boolean; expectedEventId?: string; progress?: PublishedUpdateProgress; assertActive?: () => void;
        exact?: VerifiedNappletArtifact; networkReadGranted?: boolean;
      }) => {
    if (!coordinator || !published) throw new ShellStorageError('INVALID_INPUT');
    const home = options.requirePin ? watchHomeUpdate(database, identity.sessionAuthority(), session,
      published.lookupRelays, () => pinUpdates?.getSnapshot().entries.find(entry => entry.pin === session)?.eventId) : undefined;
    let ready: PreparedPublishedSession | null = null;
    try {
      const target = captureUpdateTarget(identity.getSnapshot().session.workspace, session, !!home, signal, home?.assertActive ?? options.assertActive);
      ready = await coordinator.prepareUpdate(session, signal, review, consent, options.nearbyOnly,
        {...options, assertActive:target.assertActive});
      target.assertActive();
      if (!ready) return null;
      ready.assertActive();
      if (prepared.has(ready.descriptor.id) || running.has(ready.descriptor.id)) throw new ShellStorageError('CONFLICT');
      updateSources.set(ready, target);
      prepared.set(ready.descriptor.id, ready);
      return ready.descriptor;
    } catch (error) {
      ready?.revoke();
      home?.assertActive();
      throw error;
    } finally { home?.stop(); }
  };
  const exactSession = (session: NappletDescriptor): NappletDescriptor => {
    const state = identity.getSnapshot().session.workspace.getSnapshot();
    const current = state.workspace.sessions.find(value => value.id === session.id);
    if (state.error !== null || !current || !samePublishedPin(current, session)) throw new ShellStorageError('REVOKED');
    return current;
  };
  const bindingFor = (selected: NappletDescriptor, ready: PreparedPublishedSession, startup?: PinnedStartup): PublishedRuntimeBinding => {
    let revoked = false;
    let mounted: string | null = null;
    // Keep only binding metadata and callbacks after staging, not the HTML buffer.
    const {hostInput, assertActive: assertPreparedActive, revoke: revokePrepared} = ready;
    const host = JSON.parse(hostInput) as { configuration: string };
    const configuration = JSON.parse(host.configuration) as Omit<NativeRegistration, 'generation'>;
    const entry = nappletLinks ? { broker: nappletLinks, source: selected } : undefined;
    const assertActive = () => {
      if (revoked || updating.has(selected.id)) throw new ShellStorageError('REVOKED');
      assertPreparedActive();
      exactSession(selected);
    };
    const diagnostics = () => diagnosticSessions.trace(selected, configuration);
    const {requiredDomains, optionalDomains} = ready.artifact.manifest;
    const describeAccess = (trace: NappletDiagnostics) => {
      assertActive();
      trace.verified(requiredDomains, optionalDomains, configuration.domains);
      if (mounted) trace.ready();
    };
    const currentTrace = diagnostics();
    if (currentTrace) describeAccess(currentTrace);
    const receiver = capabilityReceiver(database, native, approvals, selected, configuration, assertActive, queries, subscriptions, resources, uploads, identityData, routing?.broker, notify, config, outbox, outboxStreams, entry, cvm, diagnostics, readCatalog);
    const sessions = identity.getSnapshot().session.workspace.getSnapshot().workspace.sessions;
    for (const [id, item] of suspended) if (!sessions.some(card => samePublishedPin(card, item.session))) suspended.delete(id);
    const previous = suspended.get(selected.id);
    const resume = previous && previous.user === configuration.user && previous.epoch === configuration.epoch &&
      samePublishedPin(previous.session, selected) ? previous.id : null;
    const checkpoint = configuration.domains.includes('storage') && supportsWorkspaceJournalCheckpoint(selected) ? createSessionCheckpoint(
      resume, () => { if (suspended.get(selected.id) === previous) suspended.delete(selected.id); }, previous?.editing) : null;
    const binding: PublishedRuntimeBinding = Object.freeze({
      describeAccess,
      neighborBusy(generation: string) {
        if (!mounted || mounted !== generation || !configuration.domains.includes('neighbor')) return;
        try { assertActive(); } catch { return; }
        diagnostics()?.neighborBusy();
      },
      hostFailed(code: string, exit?: 'crashed' | 'terminated') {
        assertActive();
        startup?.finish('failed');
        diagnostics()?.hostError(code, exit);
      },
      checkpoint,
      publishedArtifact: hostInput,
      requestedDomains: Object.freeze({ requiredDomains: ready.artifact.manifest.requiredDomains,
        optionalDomains: ready.artifact.manifest.optionalDomains }),
      ready(generation: string) {
        assertActive();
        if (mounted !== generation) diagnostics()?.ready();
        mounted = identifier(generation);
        startup?.finish('ready');
        checkpoint?.ready(mounted);
      },
      readyGeneration() {
        assertActive();
        return checkpoint?.restoring() ? null : mounted;
      },
      assertApproval(origin: ApprovalOrigin,domain?:'outbox'|'common'): void {
        assertActive();
        receiver.assertGeneration(origin.generation);
        if (domain==='common'&&(configuration.commonProfile!=='social-v1'||!configuration.domains.includes('identity')||!configuration.domains.some(value=>value==='relay'||value==='outbox')))throw new ShellStorageError('REVOKED');
        if (!configuration.domains.includes(domain ?? 'relay') ||
            origin.sessionId !== configuration.sessionId || origin.epoch !== configuration.epoch ||
            origin.user !== configuration.user || origin.publisher !== configuration.publisher ||
            origin.appId !== configuration.appId || origin.version !== configuration.version ||
            origin.instanceId !== configuration.instanceId) throw new ShellStorageError('REVOKED');
      },
      assertUpload(origin: ApprovalOrigin, requireNeighbor?:boolean): void {
        assertActive(); receiver.assertGeneration(origin.generation);
        if (!configuration.domains.includes('upload') || (requireNeighbor && !configuration.domains.includes('neighbor')) || origin.sessionId !== configuration.sessionId || origin.epoch !== configuration.epoch ||
          origin.user !== configuration.user || origin.publisher !== configuration.publisher || origin.appId !== configuration.appId ||
          origin.version !== configuration.version || origin.instanceId !== configuration.instanceId) throw new ShellStorageError('REVOKED');
      },
      revoke(): void {
        if (revoked) return;
        revoked = true;
        startup?.finish('closed');
        if (running.get(selected.id) === binding) running.delete(selected.id);
        try { receiver.revoke(); }
        finally { try { revokePrepared(); } finally { closeCapabilityReviews(selected.id); } }
      },
      receive: receiver.receive,
    });
    return binding;
  };
  const suspend = (session: NappletDescriptor, consume: boolean): boolean => {
    try {
      exactSession(session);
      const workspace = identity.getSnapshot().session.workspace.getSnapshot().workspace;
      const binding = running.get(session.id), checkpoint = binding?.checkpoint?.saved();
      if (!binding || !checkpoint || binding.readyGeneration() !== checkpoint.generation || (workspace.focusedId === session.id && !workspace.home && !workspace.overview) ||
          approvals?.service.hasCloseRisk(session.id) || uploads?.hasCloseRisk(session.id) ||
          uploads?.recovery?.hasUnresolvedOutcome(session.publisher, session.appId) ||
          cvm?.getSnapshot().pendingSessionIds.includes(session.id)) return false;
      const {user, epoch} = identity.sessionAuthority();
      if (!native.checkpointAvailable?.(checkpoint.generation, checkpoint.id, consume)) return false;
      if (consume) {
        suspended.set(session.id, {session, user, epoch, ...checkpoint});
        // Once native fences this generation, the stage must retire its WebView even if teardown reports an error.
        try { binding.revoke(); } catch { /* Native view destruction releases its remaining resources. */ }
      }
      return true;
    } catch {return false;}
  };
  return Object.freeze({
    pinUpdates,
    diagnostics(session: NappletDescriptor, enabled?: boolean) {
      try {
        exactSession(session);
        const account = identity.sessionAuthority();
        account.assertActive();
        if (enabled === false) diagnosticSessions.forget(session.id);
        let trace = diagnosticSessions.trace(session, account);
        if (enabled && !trace) {
          trace = diagnosticSessions.start(session, account);
          running.get(session.id)?.describeAccess?.(trace);
        }
        return trace?.snapshot() ?? null;
      } catch { return null; }
    },
    recordNavigationKeyboard: (id: string, visible: boolean) => running.get(id)?.checkpoint?.recordNavigationKeyboard(visible),
    canSuspend: (session: NappletDescriptor) => suspend(session, false),
    trySuspend: (session: NappletDescriptor) => suspend(session, true),
    async openPublishedLink(link: string, signal: AbortSignal, review: ConsentReview, packagedEventId?: string, waiting?: (value:boolean)=>void) {
      if (!coordinator) throw new ShellStorageError('REVOKED');
      const ready = await coordinator.openLink(link, signal, review, packagedEventId, waiting);
      const id = ready.descriptor.id;
      if (prepared.has(id) || running.has(id)) { ready.revoke(); throw new ShellStorageError('CONFLICT'); }
      prepared.set(id, ready);
      return ready.descriptor;
    },
    resolveNappletLink(link: string, signal: AbortSignal, active: () => void, networkReadGranted?: boolean, waiting?: (value: boolean) => void) {
      if (!coordinator) throw new ShellStorageError('REVOKED');
      return coordinator.resolveExact(link, signal, active, networkReadGranted, waiting);
    },
    async prepareNappletLink(artifact: VerifiedNappletArtifact, signal: AbortSignal, assertActive: () => void,
      reviewLaunch: (changesAccess: boolean, legacyReadOnlyAvailable?: boolean, savedData?: SavedDataOffer) => Promise<ReviewAnswer | 'legacy-read-only-v1'>, existing?: NappletDescriptor) {
      if (!coordinator) throw new ShellStorageError('REVOKED');
      const ready = await coordinator.prepareExact(artifact, { assertActive, reviewLaunch, ...(existing ? { existing } : {}) }, signal);
      const id = ready.descriptor.id;
      try {
        assertActive();
        if (existing) exactSession(existing);
        if (prepared.has(id) || running.has(id)) throw new ShellStorageError('CONFLICT');
        prepared.set(id, ready);
        return ready.descriptor;
      } catch (error) { ready.revoke(); throw error; }
    },
    publishedReadyGeneration(session: NappletDescriptor) {
      exactSession(session);
      return running.get(session.id)?.readyGeneration() ?? null;
    },
    publishedCapabilities(session: NappletDescriptor) {
      exactSession(session);
      return running.get(session.id)?.requestedDomains ?? prepared.get(session.id)?.artifact.manifest ?? null;
    },
    async nearbyUpdateAvailable(session: NappletDescriptor) {
      exactSession(session);
      return published?.neighborUpdates?.available(identity.sessionAuthority(),session);
    },
    preparePublishedUpdate(session: NappletDescriptor, signal: AbortSignal,
      review: (request: PublishedUpdateReview) => Promise<ReviewAnswer>, consent: ConsentReview,
      nearbyOnly=false, source?: 'home' | 'discover', expectedEventId?: string, progress?: PublishedUpdateProgress) {
      return prepareUpdate(session,signal,review,consent,{nearbyOnly, requirePin:source === 'home', expectedEventId, progress});
    },
    prepareLinkUpdate(session: NappletDescriptor, exact: VerifiedNappletArtifact, signal: AbortSignal, assertActive: () => void,
      review: (request: PublishedUpdateReview) => Promise<ReviewAnswer>, consent: ConsentReview,
      networkReadGranted=false) {
      return prepareUpdate(session,signal,review,consent,{exact,assertActive,networkReadGranted});
    },
    async openPublished(session: NappletDescriptor, signal: AbortSignal, review: ConsentReview, waiting?: (value:boolean)=>void) {
      if (!coordinator || session.source !== 'published') throw new ShellStorageError('INVALID_INPUT');
      if (running.has(session.id)) throw new ShellStorageError('CONFLICT');
      let startup: PinnedStartup | undefined;
      let ready = prepared.get(session.id);
      if (ready) prepared.delete(session.id);
      else {
        const authority = identity.sessionAuthority();
        startup = diagnosticSessions.trace(session, authority)?.pinnedStartup();
        try {
          ready = await coordinator.reopenPinned(session, signal, async request => {
            startup?.stage('Review');
            try {return await review(request);}
            finally {startup?.stage('Verification and staging');}
          }, waiting);
        } catch (error) {
          startup?.finish(signal.aborted ? 'closed' : 'failed');
          throw error;
        }
      }
      try {
        if (!samePublishedPin(ready.descriptor, session)) throw new ShellStorageError('CONFLICT');
        exactSession(session);
        ready.assertActive();
        if (routing) {
          const catalogOwner = {user: configurationUser(ready), assertActive: () => {ready.assertActive(); exactSession(session);}};
          const changedRoles = await routing.catalog.remember(catalogOwner, ready.artifact, {signal});
          if (changedRoles.length) await routing.broker.catalogChanged(catalogOwner, changedRoles);
        }
        ready.assertActive();
        const current = exactSession(session);
        const binding = bindingFor(session, ready, startup);
        if (current.title !== ready.descriptor.title) {
          const store = identity.getSnapshot().session.workspace;
          const workspace = store.getSnapshot().workspace;
          store.change({...workspace, sessions: workspace.sessions.map(value => value.id === session.id ? ready.descriptor : value)});
          ready.assertActive(); exactSession(session);
        }
        ready.releaseBody();
        running.set(session.id, binding);
        startup?.stage('Host startup');
        return binding;
      } catch (error) {
        startup?.finish(signal.aborted ? 'closed' : 'failed');
        ready.revoke();
        throw error;
      }
    },
    async prepareInstalled(handler: CatalogHandler, signal: AbortSignal, review: ConsentReview) {
      if (!coordinator) throw new ShellStorageError('REVOKED');
      const id = native.newInstanceId();
      const descriptor: NappletDescriptor = Object.freeze({id, title: handler.title, publisher: handler.publisher, appId: handler.appId, version: handler.version, source: 'published', eventId: handler.eventId});
      const ready = await coordinator.openInstalled(descriptor, signal, review);
      if (prepared.has(id) || running.has(id)) {ready.revoke(); throw new ShellStorageError('CONFLICT');}
      prepared.set(id, ready); return ready.descriptor;
    },
    async commitPublishedUpdate(previous: NappletDescriptor, next: NappletDescriptor, assertActive: () => void) {
      const ready = prepared.get(next.id);
      const target = ready && updateSources.get(ready);
      if (!ready || !target || !ready.updateAccess || !samePublishedPin(target.selected,previous)) throw new ShellStorageError('CONFLICT');
      const workspace = identity.getSnapshot().session.workspace, account = identity.sessionAuthority();
      const check = () => {
        assertActive();
        ready?.assertUpdateSource?.();
        target.assertActive();
        if (prepared.get(next.id) !== ready || !samePublishedPin(ready.descriptor,next)) throw new ShellStorageError('CONFLICT');
        ready.assertActive();
      };
      check();
      const id = target.previous.id;
      if (updating.has(id)) throw new ShellStorageError('BUSY');
      updating.add(id);
      try {
        const {updateAccess:access, savedData, settings:carry} = ready, user = account.user, assertActive = check;
        await installWithSettings({store:published?.settings, database, carry, from:previous.version, user, next, assertActive},
          () => workspace.acceptUpdate({previous:target.previous, next, access, savedData, assertActive}));
        // Sharing follows a successful install. A disconnected peer cannot undo the local commit.
        void published?.neighborUpdates?.installed(account,next,ready?.assertUpdateSource ? 'neighborhood' : 'published').catch(()=>{});
      } finally { updating.delete(id); }
    },
    discardPublished(sessionId: string) {
      diagnosticSessions.forget(sessionId);
      suspended.delete(sessionId);
      prepared.get(sessionId)?.revoke(); prepared.delete(sessionId);
      running.get(sessionId)?.revoke(); running.delete(sessionId);
    },
    revokeAllPublished() {
      diagnosticSessions.clear();
      suspended.clear();
      for (const ready of prepared.values()) ready.revoke();
      for (const binding of running.values()) binding.revoke();
      prepared.clear(); running.clear();
    },
    assertPublishedUpload(origin: ApprovalOrigin, requireNeighbor?:boolean) {
      const binding = running.get(origin.sessionId);
      if (!binding) throw new ShellStorageError('REVOKED');
      binding.assertUpload(origin,requireNeighbor);
    },
    assertPublishedApproval(origin: ApprovalOrigin,domain?:'outbox'|'common') {
      const binding = running.get(origin.sessionId);
      if (!binding) throw new ShellStorageError('REVOKED');
      binding.assertApproval(origin,domain);
    },
    descriptor(variant: Exclude<BundledVariant, 'ux-lab'>, number: number): NappletDescriptor {
      const instance = native.newInstanceId();
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(instance)) throw new ShellStorageError('INVALID_INPUT');
      const descriptor = bundledDescriptor(variant, number, instance);
      resolveBundledSession(descriptor);
      return descriptor;
    },
    open(session: NappletDescriptor): RuntimeBinding {
    const descriptor = Object.freeze({ ...session });
    const catalog = resolveBundledSession(descriptor);
    const authority = identity.sessionAuthority();
    const configuration = Object.freeze({ sessionId: identifier(session.id), epoch: authority.epoch, user: authority.user, ...catalog });
    let revoked = false;
    const assertActive = (): void => {
      authority.assertActive();
      const state = identity.getSnapshot().session.workspace.getSnapshot();
      const current = state.workspace.sessions.find(value => value.id === descriptor.id);
      if (revoked || state.error !== null || !current || current.publisher !== descriptor.publisher || current.appId !== descriptor.appId ||
          current.version !== descriptor.version || current.source !== descriptor.source || current.title !== descriptor.title) throw new ShellStorageError('REVOKED');
    };
    assertActive();
    const receiver = capabilityReceiver(database, native, approvals, descriptor, configuration, assertActive, queries, subscriptions, resources, uploads, identityData, routing?.broker, notify, config, outbox, outboxStreams, nappletLinks ? { broker: nappletLinks, source: descriptor } : undefined, undefined, undefined, readCatalog);
    return Object.freeze({ configuration: JSON.stringify(configuration),
      revoke(): void { revoked = true; receiver.revoke(); closeCapabilityReviews(descriptor.id); },
      receive: receiver.receive,
    });
  } });
}
