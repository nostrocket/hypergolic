import {supportsLegacyReadOnly, isLegacyReadOnlySelection, LEGACY_READ_ONLY_PROFILE} from './legacy-read-only.ts';
import { ReviewBusyError } from '../shell/review-slot.ts';
import { naddrEncode,neventEncode } from 'nostr-tools/nip19';
import type { IdentityTransition } from '../security/identity-transition.ts';
import type { UpdateAccess } from '../storage/access-grants.ts';
import type { ShellDatabase } from '../storage/database.ts';
import type { SQLiteModule, TrustedApp, TrustedUser } from '../storage/ports.ts';
import type {CatalogHandler} from '../routing/routing-catalog.ts';
import { conflictsWithPublishedRevision, samePublishedPin, type NappletDescriptor, type Workspace } from '../shell/workspace.ts';
import { requestFirstOpenConsent } from './first-open-consent.ts';
import { readPackagedPublication, type PackagedPublication } from './packaged-publication.ts';
import { developmentSnapshotSource } from './development-snapshot.ts';
import { createPublishedRevisionReads, ReviewedRevisionChanged } from './published-revision-reads.ts';
import { resolvePublishedManifest, PublishedLoadError, type PublishedArtifactSource } from './loader.ts';
import { createInteractiveLookup, type LookupMetrics } from './interactive-lookup.ts';
import { PublishedOpenError } from './published-open-failure.ts';
import { openPublishedArtifactCache } from './published-artifact-cache.ts';
import { descriptorForPublishedArtifact, publishedHostInput } from './published-host-input.ts';
import { stageAdmittedPublishedArtifact } from './admitted-transfer.ts';
import { registerTransferSession, PublishedTransferError, type NativePublishedTransferPort } from './native-transfer.ts';
import { retainPublishedArtifact, releasePublishedArtifact, type VerifiedNappletArtifact, type VerifiedNappletManifest } from './verified-artifact.ts';
import {updateRequest, type PublishedUpdateReview} from './update-request.ts';
import {accepted, offerForUpdate, offerSavedData, wantsOwnData, type ConsentReview, type ReviewAnswer} from './saved-data-offer.ts';
import type {SavedDataChoice, SavedDataOffer} from '../storage/version-data.ts';
import {referenceForPublishedPin} from './resolve-link.ts';
import {matchesPublishedAppKey,snapshotEventId} from './published-identity.ts';

export class PublishedSessionError extends Error {
  readonly code = 'PUBLISHED_SESSION_FAILED';
  constructor() { super('The published napplet could not be opened'); this.name = 'PublishedSessionError'; }
}
const fail = (): never => { throw new PublishedSessionError(); };
const HEX64 = /^[0-9a-f]{64}$/;
const SESSION = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export interface PreparedPublishedSession {
  readonly descriptor: NappletDescriptor;
  readonly hostInput: string;
  readonly artifact: VerifiedNappletArtifact;
  readonly updateAccess?: UpdateAccess;
  readonly savedData?: SavedDataChoice;
  readonly assertUpdateSource?: () => void;
  /** Check the identity, accepted grant, and retained native-session lifetime. */
  assertActive(): void;
  releaseBody(): void;
  revoke(): void;
}
export class PublishedDuplicateCardsError extends Error {
  constructor() { super('Close other cards for this napplet before updating.'); }
}

export type PublishedUpdateStage = 'lookup' | 'waiting' | 'review' | 'download' | 'staging' | 'install' | 'launch';
export type PublishedUpdateProgress = (stage: PublishedUpdateStage, metrics?: LookupMetrics) => void;

export type {PublishedUpdateReview} from './update-request.ts';

export interface PublishedSessionDependencies {
  readonly identity: Pick<IdentityTransition, 'sessionAuthority' | 'getSnapshot'>;
  readonly database: ShellDatabase;
  readonly sqlite: SQLiteModule;
  readonly source: PublishedArtifactSource;
  readonly backgroundSource?: PublishedArtifactSource;
  readonly packaged?: readonly PackagedPublication[];
  readonly lookupRelays: () => readonly string[];
  readonly networkRelays?: () => readonly string[];
  readonly native: NativePublishedTransferPort;
  readonly newInstanceId: () => string;
  readonly currentWorkspace?: () => Workspace;
  /** Shown on the update screen. This answer never grants access. */
  readonly readsMessages?: (napplet: Readonly<{user: string; publisher: string; appId: string; version: string}>) => boolean;
  readonly neighborUpdates?: {
    available(owner:{user:string;assertActive():void}, selected:NappletDescriptor):Promise<string|undefined>;
    candidate(owner: {user:string;assertActive():void}, selected:NappletDescriptor, previous:{created_at:number;id:string}):
      Promise<{artifact:VerifiedNappletArtifact;neighborhood:string;assertActive():void}|null>;
    installed(owner:{user:string;assertActive():void}, selected:NappletDescriptor,
      source:'published'|'neighborhood'):Promise<void>;
  };
}

type SessionPorts = PublishedSessionDependencies & {
  revisions: ReturnType<typeof createPublishedRevisionReads>;
  protectedEvents(): ReadonlySet<string>;
};

function cacheFor(ports: SessionPorts, authority: SessionAuthority, owner: TrustedApp) {
  return openPublishedArtifactCache(ports.sqlite, {
    owner, epoch: authority.epoch, currentEpoch: () => ports.identity.getSnapshot().session.epoch,
    protectedEvents: ports.protectedEvents, ...(ports.native.bodies ? {nativeBodies: ports.native.bodies} : {}),
  });
}

function assertCompatiblePin(ports: SessionPorts, descriptor: NappletDescriptor) {
  const workspace = ports.currentWorkspace?.();
  if (workspace && conflictsWithPublishedRevision(workspace, descriptor)) throw new PublishedLoadError('PUBLISHED_PIN_CONFLICT');
}

export function pinnedLink(pin: NappletDescriptor): string {
  const reference = referenceForPublishedPin(pin.publisher,pin.appId,pin.eventId!);
  return reference.kind === 5129 ? neventEncode({id:reference.eventId,kind:5129,author:pin.publisher})
    : naddrEncode(reference);
}

type PrepareRequest = Readonly<{ waiting?: (value:boolean)=>void; link?: string; packagedEventId?: string; pinned?: NappletDescriptor; newCard?: true;
  candidate?: VerifiedNappletArtifact; updateOf?: NappletDescriptor; progress?: PublishedUpdateProgress; exactOpen?: ExactOpenPreparation }>;
type ExactOpenPreparation = Readonly<{ existing?: NappletDescriptor; assertActive: () => void;
  reviewLaunch: (changesAccess: boolean, legacyReadOnlyAvailable?: boolean, savedData?: SavedDataOffer) => Promise<ReviewAnswer | typeof LEGACY_READ_ONLY_PROFILE> }>;
type SessionAuthority = ReturnType<PublishedSessionDependencies['identity']['sessionAuthority']>;

async function loadSessionArtifact(ports: SessionPorts, request: PrepareRequest,
  link: string, authority: SessionAuthority, signal: AbortSignal,
  active: () => void): Promise<{artifact: VerifiedNappletArtifact; cacheHit: boolean}> {
  const selected = request.pinned;
  let artifact: VerifiedNappletArtifact | null = request.candidate ? retainPublishedArtifact(request.candidate) : null;
  if (selected) {
    const owner: TrustedApp = Object.freeze({ user: authority.user, publisher: selected.publisher,
      appId: selected.appId, assertActive: active });
    const cache = await cacheFor(ports, authority, owner);
    try { artifact = await cache.get(selected.appId, selected.eventId!, { signal }); }
    finally { await cache.close(); }
  }
  const pinCacheHit = Boolean(selected && artifact);
  const eventId = request.packagedEventId ?? selected?.eventId;
  if (!artifact && eventId && ports.packaged?.length) {
    artifact = await readPackagedPublication(ports.packaged, link, eventId, active);
  }
  // An explicit package open must never fall through to a different revision.
  if (request.packagedEventId !== undefined && !artifact) throw new PublishedLoadError();
  const local = !artifact && ports.source.readDevelopmentSnapshot
    ? await developmentSnapshotSource(link, ports.source.readDevelopmentSnapshot, active) : null;
  if (!artifact) artifact = await ports.revisions.load(link, { source: local ?? ports.source, interactive: !local, waiting: request.waiting,
    lookupRelays: ports.lookupRelays(), signal, assertActive: active,
    ...(selected ? { pinnedEventId: selected.eventId! } : {}) }, authority);
  try {
    active();
    const cacheHit = pinCacheHit || ports.revisions.wasCached(authority, request.candidate ?? artifact);
    return {artifact, cacheHit};
  }
  catch (error) { releasePublishedArtifact(artifact); throw error; }
}

async function preparePublishedSession(ports: SessionPorts, request: PrepareRequest,
  externalSignal: AbortSignal, review: ConsentReview): Promise<PreparedPublishedSession> {
  const authority = ports.identity.sessionAuthority();
  const assertExactOpenActive = request.exactOpen?.assertActive;
  const controller = new AbortController();
  const cancel = () => controller.abort();
  if (externalSignal.aborted) cancel();
  else externalSignal.addEventListener('abort', cancel, { once: true });
  const active = () => {
    if (controller.signal.aborted) fail();
    try {
      authority.assertActive();
      registered?.assertActive();
      if (!success) assertExactOpenActive?.();
    } catch { fail(); }
    if (controller.signal.aborted) fail();
  };
  let registered: ReturnType<typeof registerTransferSession> | undefined;
  let success = false;
  let release: (() => void) | undefined;
  let ownedBody: VerifiedNappletArtifact | undefined;
  const releaseBody = () => {
    if (ownedBody) releasePublishedArtifact(ownedBody);
    ownedBody = undefined;
  };
  try {
    active();
    const selected = request.pinned;
    const updateOf = request.updateOf;
    const opensLink = request.link !== undefined && selected === undefined && request.candidate === undefined && updateOf === undefined;
    const reopensPin = request.link === undefined && selected !== undefined && request.candidate === undefined && updateOf === undefined;
    const appliesUpdate = request.link === undefined && selected === undefined && request.candidate !== undefined && updateOf !== undefined;
    const exact = request.exactOpen;
    const opensExact = exact !== undefined && request.candidate !== undefined && selected === undefined && updateOf === undefined;
    if (!opensLink && !reopensPin && !appliesUpdate && !opensExact) fail();
    if (selected && (selected.source !== 'published' || !HEX64.test(selected.publisher) ||
        !HEX64.test(selected.version) || !HEX64.test(selected.eventId ?? '') || !selected.appId ||
        !matchesPublishedAppKey(selected.appId,selected.eventId!,selected.publisher))) fail();
    const coordinate = selected ?? updateOf ?? exact?.existing;
    const link = request.link ?? (coordinate ? pinnedLink(coordinate) : '');
    const {artifact, cacheHit} = await loadSessionArtifact(ports, request, link, authority, controller.signal, active);
    ownedBody = artifact;
    const id = selected?.id ?? exact?.existing?.id ?? ports.newInstanceId();
    if (!SESSION.test(id)) fail();
    let descriptor = descriptorForPublishedArtifact(artifact, id);
    if (opensLink) assertCompatiblePin(ports, descriptor);
    const legacyAvailable = artifact.manifest.kind === 35129 && artifact.manifest.requiredDomains.length === 0 && artifact.manifest.optionalDomains.length === 0 &&
      supportsLegacyReadOnly({...descriptor, eventId: descriptor.eventId!, htmlHash: artifact.htmlHash});
    let legacyReadOnly = selected !== undefined && isLegacyReadOnlySelection(selected, authority.user);
    if (legacyReadOnly && !legacyAvailable) fail();
    const chooseExact = async (changesAccess: boolean): Promise<boolean> => {
      const decision = await exact!.reviewLaunch(changesAccess, legacyAvailable, data?.offer ?? undefined);
      active();
      if (decision === LEGACY_READ_ONLY_PROFILE && !legacyAvailable) fail();
      legacyReadOnly = decision === LEGACY_READ_ONLY_PROFILE;
      return legacyReadOnly || (data ? data.answered(decision) : decision === true);
    };
    const expected = selected ?? exact?.existing;
    if (expected && !samePublishedPin(expected, descriptor)) fail();
    if (updateOf && (artifact.manifest.kind === 5129 || snapshotEventId(updateOf.appId) || updateOf.source !== 'published' || !HEX64.test(updateOf.version) ||
        !HEX64.test(updateOf.eventId ?? '') || updateOf.publisher !== descriptor.publisher ||
        updateOf.appId !== descriptor.appId || updateOf.eventId === descriptor.eventId)) fail();
    const owner: TrustedApp = Object.freeze({ user: authority.user, publisher: descriptor.publisher,
      appId: descriptor.appId, assertActive: active });
    const grant = ports.database.bindApp(owner);
    let data: Awaited<ReturnType<typeof offerSavedData>> | undefined;
    let admission;
    let updateAccess: UpdateAccess | undefined;
    let reviewed = false;
    let declined = false;
    try {
      // An update asks about saved data in its own review and moves it when it commits.
      if (!updateOf) data = await offerSavedData(grant.port, artifact, authority.user,
        {reopening: reopensPin && !request.newCard || exact?.existing !== undefined, signal: controller.signal});
      const ask: ConsentReview = data ? data.ask(review) : review;
      admission = await requestFirstOpenConsent(artifact, owner, grant.port, controller.signal, active, exact ? async () => {
        reviewed = true;
        return chooseExact(true);
      } : async request => {
        const approved = accepted(await ask(request));
        declined = !approved;
        return approved;
      }, reopensPin ? 'saved-pin' : opensLink ? 'direct-open' : 'review',
      updateOf ? access => { updateAccess = access; } : undefined);
      active();
      if (exact && !reviewed && !await chooseExact(false)) fail();
      if (data && !await data.confirm(review)) {
        declined = true;
        fail();
      }
    } catch (error) {
      if (declined && (reopensPin || opensLink)) {
        active();
        throw new PublishedOpenError('review-cancelled');
      }
      throw error;
    } finally { grant.revoke(); }
    active();
    if (legacyReadOnly) descriptor = Object.freeze({...descriptor, legacyReadOnly: true, legacyReadOnlyUser: authority.user});
    active();
    request.progress?.('staging');
    release = ports.revisions.hold(authority, artifact);
    if (!cacheHit) {
      const cache = await cacheFor(ports, authority, owner);
      try { await cache.put(artifact, { signal: controller.signal }); }
      finally { await cache.close(); }
    }
    if (opensLink) assertCompatiblePin(ports, descriptor);
    active();
    await data?.settle(ports.database, owner, admission.domains);
    active();
    registered = registerTransferSession(ports.native, id);
    const handle = await stageAdmittedPublishedArtifact(admission, artifact, id, ports.native,
      controller.signal, active, registered.revoke);
    active();
    const hostInput = publishedHostInput(artifact, admission, descriptor, authority, handle, ports.networkRelays?.() ?? []);
    success = true;
    return Object.freeze({ descriptor, hostInput, artifact, releaseBody, updateAccess,
      assertActive: () => { active(); admission.assertActive(); },
      revoke: () => {
        controller.abort();
        releaseBody();
        release?.();
        registered?.revoke();
      },
    });
  } catch (error) {
    if (error instanceof ReviewBusyError) throw error;
    if (((request.link !== undefined || request.pinned) && (error instanceof PublishedLoadError || error instanceof PublishedOpenError)) ||
        ((request.link !== undefined || request.pinned || request.exactOpen || request.updateOf) && error instanceof PublishedTransferError)) {
      active();
      throw error;
    }
    return fail();
  }
  finally {
    externalSignal.removeEventListener('abort', cancel);
    if (!success) {
      releaseBody();
      release?.();
      controller.abort();
      if (registered) try { registered.revoke(); } catch { /* Native owner also expires. */ }
    }
  }
}

type UpdateOptions = {
  requirePin?: boolean;
  progress?: PublishedUpdateProgress;
  nearbyOnly?: boolean;
  expectedEventId?: string;
  exact?: VerifiedNappletArtifact;
  networkReadGranted?: boolean;
  assertActive?: () => void;
};

async function preparePublishedUpdate(ports: SessionPorts, selected: NappletDescriptor,
  signal: AbortSignal, reviewUpdate: (request: PublishedUpdateReview) => Promise<ReviewAnswer>,
  reviewConsent: ConsentReview, options: UpdateOptions): Promise<PreparedPublishedSession | null> {
  if (selected.source !== 'published' || snapshotEventId(selected.appId) || !HEX64.test(selected.version)) fail();
  const authority = ports.identity.sessionAuthority();
  const active = () => {
    authority.assertActive();
    options.assertActive?.();
    if (signal.aborted) fail();
  };
  active();
  const link = pinnedLink(selected);
  const owner = {user:authority.user, publisher:selected.publisher, appId:selected.appId, assertActive:active};
  const cache = await cacheFor(ports, authority, owner);
  let previous: VerifiedNappletManifest | null;
  try { previous = await cache.manifest(selected.eventId!, {signal}); }
  finally { await cache.close(); }
  active();
  if (!previous && options.nearbyOnly) return null;
  // Both manifests share one recovery budget. No read after a decision may resume automatically.
  const initialLookup = options.requirePin && !options.nearbyOnly && !options.exact
    ? createInteractiveLookup(waiting => options.progress?.(waiting ? 'waiting' : 'lookup'),
      metrics => options.progress?.('lookup', metrics))
    : resolvePublishedManifest;
  if (!previous) previous = await initialLookup(link, {source:ports.source, signal, assertActive:active,
    lookupRelays:ports.lookupRelays(), pinnedEventId:selected.eventId!});
  active();
  if (previous.aggregateHash !== selected.version || previous.eventId !== selected.eventId) throw new PublishedLoadError();
  const nearby = options.nearbyOnly ? await ports.neighborUpdates?.candidate(authority,selected,previous) : null;
  if (!nearby && options.nearbyOnly) return null;
  const lookup = () => ({source:ports.source, signal, assertActive:active, lookupRelays:ports.lookupRelays(),
    ...(options.networkReadGranted ? {networkRelays:ports.networkRelays?.() ?? []} : {})});
  let candidate = nearby?.artifact ?? (options.exact ? retainPublishedArtifact(options.exact) : undefined);
  let expected = options.expectedEventId;
  const reviewed = new Set<string>();
  try {
    // A moving publication can prompt a fresh review, but cannot keep the user in an unbounded loop.
    for (let attempt = 0; attempt < 3; attempt++) {
      active();
      options.progress?.('lookup');
      const resolve = attempt === 0 ? initialLookup : resolvePublishedManifest;
      const next = candidate?.manifest ?? await resolve(link, lookup());
      active();
      if (next.id === previous.id) return null;
      const request = updateRequest(selected, previous, next, !!expected && expected !== next.id,
        {readsMessages:ports.readsMessages?.({...selected, user:authority.user}) ?? false,
          savedData:await offerForUpdate(ports.database, owner, selected, next.aggregateHash, signal), neighborhood:nearby?.neighborhood});
      active();
      if (reviewed.has(next.id)) throw new PublishedLoadError('PUBLISHED_REVISION_CONFLICT');
      options.progress?.('review');
      const answer = await reviewUpdate(request);
      if (!accepted(answer)) fail();
      const savedData = request.savedData && (wantsOwnData(answer) ? 'own' as const : 'latest' as const);
      reviewed.add(next.id);
      active();
      nearby?.assertActive();
      expected = next.id;
      options.progress?.('download');
      try { candidate ??= await ports.revisions.load(link, lookup(), authority, expected); }
      catch (error) {
        if (error instanceof ReviewedRevisionChanged) continue;
        throw error;
      }
      active();
      options.progress?.('review');
      const prepared = await preparePublishedSession(ports, {candidate, updateOf:selected, progress:options.progress}, signal, async request => {
        active();
        nearby?.assertActive();
        const consent = await reviewConsent(request);
        active();
        nearby?.assertActive();
        return consent;
      });
      const ready = savedData ? {...prepared, savedData} : prepared;
      try {
        active();
        if (nearby) {
          nearby.assertActive();
          return {...ready, assertUpdateSource:nearby.assertActive};
        }
        // Recheck after the last user decision and transfer, before any durable grant or pin change.
        options.progress?.('lookup');
        const latest = await resolvePublishedManifest(link, lookup());
        active();
        if (latest.id === expected) return ready;
      } catch (error) { ready.revoke(); throw error; }
      ready.revoke();
      releasePublishedArtifact(candidate);
      candidate = undefined;
    }
    throw new PublishedLoadError('PUBLISHED_REVISION_CONFLICT');
  } finally {
    if (candidate) releasePublishedArtifact(candidate);
  }
}

/** This coordinator is process-owned; no reference to it is passed into guest content. */
export function createPublishedSessionCoordinator(dependencies: PublishedSessionDependencies) {
  const revisions = createPublishedRevisionReads(async (authority, publisher, appId, eventId, signal, assertActive) => {
    const cache = await cacheFor(ports, authority, {user: authority.user, publisher, appId, assertActive});
    try { return await cache.get(appId, eventId, {signal}); }
    finally { await cache.close(); }
  });
  const ports: SessionPorts = {...dependencies, revisions,
    protectedEvents() {
      const ids = revisions.protectedEvents();
      const workspace = dependencies.currentWorkspace?.();
      if (workspace) for (const item of [...workspace.sessions, ...workspace.pins ?? []]) {
        if (item.source === 'published' && item.eventId) ids.add(item.eventId);
      }
      return ids;
    },
  };
  return Object.freeze({
    async cachedCatalogEntry(owner: TrustedUser, handler: CatalogHandler, signal: AbortSignal) {
      const authority = ports.identity.sessionAuthority();
      owner.assertActive();
      if (authority.user !== owner.user || signal.aborted) return fail();
      const cache = await cacheFor(ports, authority, {...owner, publisher:handler.publisher, appId:handler.appId});
      try {
        const artifact = await cache.get(handler.appId, handler.eventId, {signal, repairCorrupt:false});
        try { return artifact?.manifest.aggregateHash === handler.version; }
        finally { if (artifact) releasePublishedArtifact(artifact); }
      } finally { await cache.close(); }
    },
    openLink: async (link: string, signal: AbortSignal, review: ConsentReview, packagedEventId?: string, waiting?: (value:boolean)=>void) =>
      (await preparePublishedSession(ports, { link, packagedEventId, waiting }, signal, review)) ?? fail(),
    resolveExact: (link: string, signal: AbortSignal, assertActive: () => void, networkReadGranted = false, waiting?: (value: boolean) => void) =>
      revisions.load(link, { source: ports.source, interactive: true, waiting, lookupRelays: ports.lookupRelays(),
        ...(networkReadGranted ? {networkRelays: ports.networkRelays?.() ?? []} : {}),
        signal, assertActive }, ports.identity.sessionAuthority()),
    prepareExact: (candidate: VerifiedNappletArtifact, exactOpen: ExactOpenPreparation, signal: AbortSignal) =>
      preparePublishedSession(ports, { candidate, exactOpen }, signal, async () => false),
    reopenPinned: async (descriptor: NappletDescriptor, signal: AbortSignal, review: ConsentReview, waiting?: (value:boolean)=>void) =>
      (await preparePublishedSession(ports, { pinned: descriptor, waiting }, signal, review)) ?? fail(),
    /** Opens an installed napplet as a new card. */
    openInstalled: (descriptor: NappletDescriptor, signal: AbortSignal, review: ConsentReview) =>
      preparePublishedSession(ports, { pinned: descriptor, newCard: true }, signal, review),
    prepareUpdate: (selected: NappletDescriptor, signal: AbortSignal,
      reviewUpdate: (request: PublishedUpdateReview) => Promise<ReviewAnswer>, reviewConsent: ConsentReview, nearbyOnly=false, options: UpdateOptions = {}) =>
      preparePublishedUpdate(ports, selected, signal, reviewUpdate, reviewConsent, {...options, nearbyOnly}),
  });
}
