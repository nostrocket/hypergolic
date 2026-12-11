import type {HardBlocks} from './hard-blocks.ts';
import type {createZapReceiptReader} from './zap-receipts.ts';
import type {IdentityPermissionScope} from './identity-permissions.ts';
import type {createBookmarkSource} from '../lists/bookmarks.ts';
import {acceptedBadges, BADGE_BUNDLE_FILTERS, fetchAcceptedBadges} from './identity-badges.ts';
import type { RelayQueryService } from '../network/native-relay-query.ts';
import { RelayQueryDataError, RelayQueryError } from '../network/relay-query-contract.ts';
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

/** Process-owned resolver. No cache, relay port, clock or owner can be selected by guest JSON. */
export function createIdentityDataService(cache: IdentityCache, queries: RelayQueryService, now: () => number = Date.now, permissions?: IdentityPermissionPort,
  connectedKey?: (user:string,epoch:number)=>string,
  bookmarks?: ReturnType<typeof createBookmarkSource>, zaps?: ReturnType<typeof createZapReceiptReader>, blocks?: HardBlocks): TrustedIdentityDataPort {
  let pending = 0, guestPending = 0;
  const activeKeys = new Set<string>();
  async function resolve(request: IdentityRequest, user: string, registration: NativeRegistration | null, signal: AbortSignal, assertActive: () => void): Promise<CapabilityReply> {
    const active = () => { if (signal.aborted) throw new IdentityDataError('identity request cancelled'); assertActive(); };
    active();
    if (request.type === 'identity.getPublicKey') return identityResult(request, registration && connectedKey ? connectedKey(user,registration.epoch) : '');
    if (registration && connectedKey && !connectedKey(user,registration.epoch)) return identityFailure(request,'identity signer disconnected');
    const privateRead = request.type === 'identity.getList' && request.visibility === 'private';
    const zapRead = request.type === 'identity.getZaps' && zaps !== undefined;
    if (privateRead && !bookmarks) return identityFailure(request, 'private bookmarks unavailable');
    const blockRead = request.type === 'identity.getBlocked' && blocks !== undefined;
    const scope = privateRead ? 'private-bookmarks' : zapRead ? 'zaps' : blockRead ? 'blocks' : undefined;
    let projection: IdentityProjection | undefined;
    if (!scope) {
      try {
        projection = request.type === 'identity.getBadges'
          ? {key:'badges',field:'badges',sensitive:false,filters:BADGE_BUNDLE_FILTERS,project:events=>acceptedBadges(events,user)}
          : identityProjection(request,user);
      } catch (error) {return identityFailure(request,error instanceof IdentityDataError ? error.message : 'identity data unavailable');}
    }
    const key = user + ':' + (scope ?? projection!.key);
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
      if (scope || projection?.sensitive) {
        if (!permissions || !registration) throw new IdentityDataError(scope ? 'identity access requires approval' : 'public list access requires approval');
        permissionActive = await permissions.authorize(registration, controller.signal, live, stop, scope);
        live();
      }
      if (privateRead) {
        const entries = await bookmarks!.read(user, controller.signal, live);
        live();
        return Object.freeze({type: 'identity.getList.result', id: request.id, entries});
      }
      if (zapRead) {
        const receipts = await zaps(user,controller.signal,live);
        live();
        return Object.freeze({type:'identity.getZaps.result',id:request.id,zaps:receipts});
      }
      if (blockRead) {
        const pubkeys = blocks.read(user);
        live();
        return Object.freeze({type: 'identity.getBlocked.result', id: request.id, pubkeys});
      }
      if (!projection) throw new IdentityDataError();
      const timestamp = now();
      if (!Number.isSafeInteger(timestamp) || timestamp < 0) throw new IdentityDataError();
      const stored = await readCachedProjection(cache, user, projection, live, controller.signal);
      live();
      const cached = stored?.events ?? null;
      const age = stored ? timestamp - stored.fetchedAt : Infinity;
      let selected = cached;
      if (cached === null || age < 0 || age >= IDENTITY_LIMITS.freshMs) {
        let fetched: readonly import('nostr-tools/pure').NostrEvent[] | undefined;
        let observed = true;
        try {
          if (projection.key === 'badges') {const bundle = await fetchAcceptedBadges(user, cached, queries, controller.signal, live); fetched = bundle.events; observed = bundle.observedRoot;}
          else {const rows = await queries.query(projection.filters, controller.signal, live); fetched = verifiedIdentityEvents(rows.map(value => value.event), projection.filters);}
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
            await cache.write(user, projection.key, { fetchedAt: timestamp, events: selected }, live, controller.signal);
          }
        }
      }
      live();
      return Object.freeze({ type: `${request.type}.result`, id: request.id, [projection.field]: projection.project(selected ?? []) });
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
