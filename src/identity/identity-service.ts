import type {HardBlocks} from './hard-blocks.ts';
import type {createZapReceiptReader} from './zap-receipts.ts';
import type {IdentityPermissionScope} from './identity-permissions.ts';
import type {createBookmarkSource} from '../lists/bookmarks.ts';
import {acceptedBadges, BADGE_BUNDLE_FILTERS, fetchAcceptedBadges} from './identity-badges.ts';
import type { RelayQueryService } from '../network/native-relay-query.ts';
import { RelayQueryDataError, RelayQueryError } from '../network/relay-query-contract.ts';
import {allowsReviewedData} from '../runtime/reviewed-data-access.ts';
import { identityResult, type CapabilityReply, type NativeRegistration } from '../runtime/capability-protocol.ts';
import {identityProjection, type IdentityProjection} from './identity-projection.ts';
import { publicKey } from '../storage/codec.ts';
import { ShellStorageError } from '../storage/ports.ts';
import type { IdentityCache } from './identity-cache.ts';
import { IDENTITY_LIMITS, IdentityDataError, identityFailure, latestIdentityEvent, verifiedIdentityEvents, type IdentityRequest, type ProfileData } from './identity-contract.ts';

export interface IdentityPermissionPort {
  authorize(registration: NativeRegistration, signal: AbortSignal, assertActive: () => void, onRevoke?: () => void, scope?: IdentityPermissionScope): Promise<() => void>;
}
export interface IdentityDataPort {
  profileCacheUsage?(owner:NativeRegistration, assertActive:() => void):Promise<number | null>;
  readonly allowsRelayAuthor?: ((user: string, author: string) => boolean) | undefined;
  readonly publicKey?: ((user:string,epoch:number)=>string) | undefined;
  read(request: IdentityRequest, registration: NativeRegistration, signal: AbortSignal, assertActive: () => void): Promise<CapabilityReply>;
}
/** App-only profile read; no synthetic guest registration or guest-selected owner. */
export interface TrustedIdentityDataPort extends IdentityDataPort {
  readProfile(user: string, signal: AbortSignal, assertActive: () => void): Promise<ProfileData | null>;
}
async function readCachedProjection(cache: IdentityCache, user: string, projection: IdentityProjection, live: () => void, signal: AbortSignal) {
  try {
    const stored = await cache.read(user, projection.key, live, signal);
    live();
    if (!stored) return null;
    const events = verifiedIdentityEvents(stored.events, projection.filters);
    projection.project(events);
    return {events, fetchedAt: stored.fetchedAt};
  } catch (error) {
    live();
    if (error instanceof IdentityDataError || error instanceof ShellStorageError && error.code === 'CORRUPT_STORAGE') return null;
    throw error;
  }
}

async function projectIdentityRead(cache: IdentityCache, queries: RelayQueryService, now: () => number,
  user: string, projection: IdentityProjection, signal: AbortSignal, live: () => void) {
  const timestamp = now();
  if (!Number.isSafeInteger(timestamp) || timestamp < 0) throw new IdentityDataError();
  const stored = await readCachedProjection(cache, user, projection, live, signal);
  live();
  const cached = stored?.events ?? null;
  const age = stored ? timestamp - stored.fetchedAt : Infinity;
  let selected = cached;
  if (cached === null || age < 0 || age >= IDENTITY_LIMITS.freshMs) {
    let fetched: readonly import('nostr-tools/pure').NostrEvent[] | undefined;
    let observed = true;
    try {
      if (projection.key === 'badges') {const bundle = await fetchAcceptedBadges(user, cached, queries, signal, live); fetched = bundle.events; observed = bundle.observedRoot;}
      else {const rows = await queries.query(projection.filters, signal, live); fetched = verifiedIdentityEvents(rows.map(value => value.event), projection.filters);}
    }
    catch (error) { live(); if (error instanceof IdentityDataError) throw error; if (!cached || error instanceof RelayQueryDataError || !(error instanceof RelayQueryError)) throw new IdentityDataError(); }
    live();
    if (fetched) {
      const events = verifiedIdentityEvents(fetched, projection.filters);
      projection.project(events);
      const latest = latestIdentityEvent([...(cached ?? []), ...events]);
      selected = projection.key === 'badges' ? events : latest ? Object.freeze([latest]) : Object.freeze([]);
      // An empty EOSE cannot revoke a previously observed signed replaceable event.
      if (observed && (events.length > 0 || !cached || cached.length === 0)) {
        await cache.write(user, projection.key, { fetchedAt: timestamp, events: selected }, live, signal);
      }
    }
  }
  live();
  return projection.project(selected ?? []);
}
type IdentitySources = Readonly<{
  cache: IdentityCache;
  queries: RelayQueryService;
  now: () => number;
  bookmarks: ReturnType<typeof createBookmarkSource> | undefined;
  zaps: ReturnType<typeof createZapReceiptReader> | undefined;
  blocks: HardBlocks | undefined;
}>;
type IdentityRead = Readonly<{
  key: string;
  sensitive: boolean;
  scope?: IdentityPermissionScope;
  read(signal: AbortSignal, active: () => void): Promise<CapabilityReply>;
}>;
function identityRead(request: IdentityRequest, user: string, {cache, queries, now, bookmarks, zaps, blocks}: IdentitySources): IdentityRead {
  const reply = (field: string, value: unknown) => Object.freeze({type:`${request.type}.result`,id:request.id,[field]:value});
  if (request.type === 'identity.getList' && request.visibility === 'private') {
    if (!bookmarks) throw new IdentityDataError('private bookmarks unavailable');
    return {key:'private-bookmarks', sensitive:true, scope:'private-bookmarks', async read(signal, active) {
      const entries = await bookmarks.read(user, signal, active);
      active();
      return reply('entries', entries);
    }};
  }
  if (request.type === 'identity.getZaps' && zaps) {
    return {key:'zaps', sensitive:true, scope:'zaps', async read(signal, active) {
      const receipts = await zaps(user, signal, active);
      active();
      return reply('zaps', receipts);
    }};
  }
  if (request.type === 'identity.getBlocked' && blocks) {
    return {key:'blocks', sensitive:true, scope:'blocks', async read(_signal, active) {
      const pubkeys = blocks.read(user);
      active();
      return reply('pubkeys', pubkeys);
    }};
  }
  const projection: IdentityProjection = request.type === 'identity.getBadges'
    ? {key:'badges',field:'badges',sensitive:false,filters:BADGE_BUNDLE_FILTERS,project:events=>acceptedBadges(events,user)}
    : identityProjection(request,user);
  return {key:projection.key, sensitive:projection.sensitive, async read(signal, active) {
    const value = await projectIdentityRead(cache,queries,now,user,projection,signal,active);
    active();
    return reply(projection.field, value);
  }};
}

/** Process-owned resolver. No cache, relay port, clock or owner can be selected by guest JSON. */
export function createIdentityDataService(cache: IdentityCache, queries: RelayQueryService, now: () => number = Date.now, permissions?: IdentityPermissionPort,
  connectedKey?: (user:string,epoch:number)=>string,
  bookmarks?: ReturnType<typeof createBookmarkSource>, zaps?: ReturnType<typeof createZapReceiptReader>, blocks?: HardBlocks): TrustedIdentityDataPort {
  let pending = 0, guestPending = 0;
  const activeKeys = new Set<string>();
  const publicSources = {cache, queries, now, bookmarks:undefined, zaps:undefined, blocks:undefined};
  const sources = {...publicSources, bookmarks, zaps, blocks};
  async function resolve(request: IdentityRequest, user: string, registration: NativeRegistration | null, signal: AbortSignal, assertActive: () => void): Promise<CapabilityReply> {
    const active = () => { if (signal.aborted) throw new IdentityDataError('identity request cancelled'); assertActive(); };
    active();
    if (request.type === 'identity.getPublicKey') return identityResult(request, registration && connectedKey ? connectedKey(user,registration.epoch) : '');
    if (registration && connectedKey && !connectedKey(user,registration.epoch)) return identityFailure(request,'identity signer disconnected');
    let read: IdentityRead;
    try {read = identityRead(request, user, registration && !allowsReviewedData(registration, 'identity') ? publicSources : sources);}
    catch (error) {return identityFailure(request,error instanceof IdentityDataError ? error.message : 'identity data unavailable');}
    const key = user + ':' + read.key;
    // Keep one of the bounded slots available to the shell during guest reviews.
    if (pending >= IDENTITY_LIMITS.concurrent || registration && guestPending >= IDENTITY_LIMITS.concurrent - 1 || activeKeys.has(key)) return identityFailure(request, 'identity data busy');
    pending++; if (registration) guestPending++; activeKeys.add(key);
    const controller = new AbortController();
    const stop = () => controller.abort();
    signal.addEventListener('abort', stop, { once: true });
    const timer = setTimeout(stop, IDENTITY_LIMITS.timeoutMs);
    const live = () => { active(); permissionActive?.(); if (controller.signal.aborted) throw new IdentityDataError('identity request expired'); };
    let permissionActive: (() => void) | null = null;
    let rejectCancelled!: () => void;
    const cancelled = new Promise<never>((_, reject) => { rejectCancelled = () => reject(new IdentityDataError('identity request cancelled or expired')); });
    controller.signal.addEventListener('abort', rejectCancelled, { once: true });
    const work = async (): Promise<CapabilityReply> => {
      live();
      if (read.sensitive) {
        if (!permissions || !registration) throw new IdentityDataError(read.scope ? 'identity access requires approval' : 'public list access requires approval');
        permissionActive = await permissions.authorize(registration, controller.signal, live, stop, read.scope);
        live();
      }
      return read.read(controller.signal,live);
    };
    try { return await Promise.race([work(), cancelled]); } catch (error) {
      active();
      return identityFailure(request, error instanceof IdentityDataError ? error.message : 'identity data unavailable');
    } finally {
      controller.signal.removeEventListener('abort', rejectCancelled);
      activeKeys.delete(key); clearTimeout(timer); signal.removeEventListener('abort', stop); controller.abort(); pending--; if (registration) guestPending--;
    }
  }
  return Object.freeze({ publicKey:connectedKey,allowsRelayAuthor:blocks?.allows,
    async profileCacheUsage(owner:NativeRegistration, assertActive:() => void) {
      if (!cache.profileUsage || !owner.domains.includes('identity') || !connectedKey?.(owner.user,owner.epoch)) return null;
      const bytes = await cache.profileUsage(owner.user,assertActive);
      assertActive();
      return connectedKey(owner.user,owner.epoch) ? bytes : null;
    },
    read(request: IdentityRequest, registration: NativeRegistration, signal: AbortSignal, assertActive: () => void) {
      return resolve(request, publicKey(registration.user), registration, signal, assertActive);
    },
    async readProfile(user: string, signal: AbortSignal, assertActive: () => void) {
      const result = await resolve({type: 'identity.getProfile', id: 'shell-profile'}, publicKey(user), null, signal, assertActive);
      if (result.error) throw new IdentityDataError();
      return result.profile as ProfileData | null;
    },
  });
}
