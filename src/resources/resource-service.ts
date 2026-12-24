import {readHashtree, type HashtreeDecrypt} from './hashtree-read.ts';
import {resolveHashtreeRoot} from './hashtree-root.ts';
import {MAX_HTML_BYTES} from '../napplets/artifact-limits.ts';
import {UPDATE_RESOURCE_MS, updateResourceMime} from './resource-update.ts';
import {authorityEvents} from '../runtime/authority-events.ts';
import { RequestHistory } from '../runtime/request-history.ts';
import { createResourceScheduler } from './resource-scheduler.ts';
import { mapResourceItems } from './bounded-map.ts';
import { decode } from 'nostr-tools/nip19';
import type { NativeRegistration } from '../runtime/capability-protocol.ts';
import type { RelayQueryService } from '../network/native-relay-query.ts';
import { parseQueryFilters, verifyQueryEvent } from '../network/relay-query-contract.ts';
import { decodeNativePublishedBody } from '../napplets/native-published-https.ts';
import {prepareResourceBytes} from './resource-image.ts';
import { ResourceError, RESOURCE_LIMITS, parseResourceURL, resourceServerOrigin, resourceInfo,
  type ResourceRequest, type ResourceTarget, type ResourceURL, type ResourceBytes, type ResourceErrorCode } from './resource-contract.ts';

export type ResourceAuthority = Readonly<{ nativeToken: string; assertActive(): void; extendUpdate?(): number }>;
export interface ResourceResolvers {
  /** App-only native port: DNS/pinned TLS/body bound and captured native lease are mandatory. */
  https(url: string, signal: AbortSignal, assertActive: () => void, nativeToken: string, maxBytes?: number): Promise<Uint8Array<ArrayBuffer>>;
  neighborhood?(registration: NativeRegistration, addresses: readonly string[], hash: string, active: () => void, registrationActive: () => void, verified: (address: string) => void):
    Promise<{bytes: Uint8Array<ArrayBuffer>; updateFile?:boolean; revalidate: () => Promise<void>}>;
  extendUpdate?(token: string, address: string, hash: string): boolean;
  rasterizeSvg?(svg: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>>;
  decryptHashtree?: HashtreeDecrypt;
  servers(): readonly string[];
  query?: RelayQueryService;
  sha256(bytes: Uint8Array<ArrayBuffer>): Promise<string>;
  now?: () => number;
}
type Item = Readonly<{ url: string; ok: true; value: ResourceBytes }> |
  Readonly<{ url: string; ok: false; error: ResourceErrorCode }>;
const WEB_CACHE_MS = 60_000;
/** Only content that can change under the same address expires. */
type CacheEntry = { value: ResourceBytes; used: number; storedAt?: number };
type Active = (signal?: AbortSignal, authority?: ResourceAuthority) => void;
async function executeResource(request: ResourceRequest, authority: ResourceAuthority, active: Active,
  pending: Map<string, AbortController>, seen: RequestHistory, info: () => ReturnType<typeof resourceInfo>,
  now: () => number, bytes: (target: ResourceTarget, signal: AbortSignal, authority: ResourceAuthority) => Promise<ResourceBytes>)
  : Promise<Readonly<Record<string, unknown>> | null> {
active(undefined, authority);
if (request.type === 'resource.cancel') { pending.get(request.id)?.abort(); return null; }
const rejected = seen.claim(request.id);
if (rejected) throw new ResourceError(rejected === 'quota' ? 'quota-exceeded' : 'invalid-request');
if (request.type === 'resource.info') return { type: 'resource.info.result', id: request.id, info: info() };
const start = now();
let deadline = start + RESOURCE_LIMITS.requestMs;
const controller = new AbortController();
let timer = setTimeout(() => controller.abort(), RESOURCE_LIMITS.requestMs);
const original = authority;
authority = {nativeToken: original.nativeToken, assertActive() {
  original.assertActive();
  const time = now();
  if (!Number.isFinite(time) || time < start || time >= deadline) throw new ResourceError('timeout');
}, extendUpdate() {
  this.assertActive();
  deadline = start + UPDATE_RESOURCE_MS;
  const remaining = deadline - now();
  clearTimeout(timer);
  timer = setTimeout(() => controller.abort(), remaining);
  return remaining;
}};
pending.set(request.id, controller);
const unwatch = authorityEvents.abortWith(controller, () => active(undefined, authority));
try {
  // A verified sibling may keep the batch alive. Each item keeps its own original
  // deadline unless this item independently proves a signed, scoped version file.
  const readItem = (target: ResourceTarget) => {
    let verified = false;
    const item: ResourceAuthority = {
      nativeToken: authority.nativeToken,
      assertActive() {
        authority.assertActive();
        if (!verified && now() >= start + RESOURCE_LIMITS.requestMs) throw new ResourceError('timeout');
      },
      extendUpdate() {
        this.assertActive();
        const remaining = authority.extendUpdate!();
        verified = true;
        return remaining;
      },
    };
    return bytes(target, controller.signal, item);
  };
  if (request.type === 'resource.bytes') return { type: 'resource.bytes.result', id: request.id, value: await readItem(request) };
  const resolved = await mapResourceItems(request.requests, async item => {
    const {url} = item;
    active(controller.signal, authority);
    if ('error' in item) return {url, ok:false, error:item.error} as const;
    try { return {url, ok:true, value:await readItem(item)} as const; }
    catch(error) { active(controller.signal, authority); return {url, ok:false,
      error:error instanceof ResourceError ? error.code : 'network-error'} as const; }
  });
  const batchLimit=resolved.some(item=>item.ok && item.value.updateHash)?MAX_HTML_BYTES:RESOURCE_LIMITS.fileBytes;
  let publicBytes=0,aggregate=0;
  const items: Item[] = resolved.map(item => {
    if (!item.ok) return item;
    if (item.value.bytes.byteLength > batchLimit - aggregate || (!item.value.updateHash && item.value.bytes.byteLength>RESOURCE_LIMITS.fileBytes-publicBytes)) return {url:item.url,ok:false,error:'quota-exceeded'};
    aggregate += item.value.bytes.byteLength;if(!item.value.updateHash)publicBytes+=item.value.bytes.byteLength;return item;
  });
  return { type: 'resource.bytesMany.result', id: request.id, items };
} finally { controller.abort(); clearTimeout(timer); unwatch(); pending.delete(request.id); }
}
async function nostr(resolvers: ResourceResolvers, active: Active, reference: string, signal: AbortSignal, authority: ResourceAuthority): Promise<Uint8Array<ArrayBuffer>> {
  if (!resolvers.query) throw new ResourceError('unsupported-scheme');
  let pointer: ReturnType<typeof decode>;
  try { pointer = decode(reference); } catch { throw new ResourceError('decode-failed'); }
  const filter = pointer.type === 'note' ? { ids: [pointer.data], limit: 1 }
    : pointer.type === 'nevent' ? { ids: [pointer.data.id], ...(pointer.data.author ? { authors: [pointer.data.author] } : {}), limit: 1 }
    : pointer.type === 'naddr' ? { authors: [pointer.data.pubkey], kinds: [pointer.data.kind], '#d': [pointer.data.identifier], limit: 1 } : null;
  if (!filter) throw new ResourceError('decode-failed');
  const filters = parseQueryFilters([filter]);
  const result = await resolvers.query.query(filters, signal, () => active(signal, authority));
  active(signal, authority);
  if (!result.length) throw new ResourceError('not-found');
  const event = verifyQueryEvent(result[0]!.event, filters);
  if (event.kind === 4 || event.kind === 1059) throw new ResourceError('blocked-by-policy');
  return new TextEncoder().encode(JSON.stringify(event));
}
async function resolve(resolvers: ResourceResolvers, active: Active, target: ResourceURL,
  options: Readonly<{configured: readonly string[]; hints?: readonly string[]}>, signal: AbortSignal,
  authority: ResourceAuthority): Promise<Uint8Array<ArrayBuffer>> {
  if (target.scheme === 'https') return resolvers.https(target.url, signal, () => active(signal, authority), authority.nativeToken);
  if (target.scheme === 'nostr') return nostr(resolvers, active, target.reference, signal, authority);
  if (target.scheme === 'data') {
    const match = /^data:([^,]*),(.*)$/s.exec(target.url);
    if (!match) throw new ResourceError('decode-failed');
    try {
      if (/;base64$/i.test(match[1]!)) return match[2] === '' ? new Uint8Array() : decodeNativePublishedBody(match[2]);
      const output: number[] = [];
      const data = match[2]!;
      for (let i = 0; i < data.length;) {
        if (data[i] === '%') {
          if (!/^[0-9a-f]{2}$/i.test(data.slice(i + 1, i + 3))) throw new ResourceError('decode-failed');
          output.push(Number.parseInt(data.slice(i + 1, i + 3), 16)); i += 3;
        } else {
          const char = String.fromCodePoint(data.codePointAt(i)!);
          output.push(...new TextEncoder().encode(char)); i += char.length;
        }
      }
      return new Uint8Array(output);
    } catch { throw new ResourceError('decode-failed'); }
  }
  const hints = target.scheme === 'blossom' ? target.servers ?? [] : [];
  const hinted = new Set([...(options.hints ?? []), ...hints]);
  const servers = [...options.configured].sort((left, right) => Number(hinted.has(right)) - Number(hinted.has(left)));
  const check = () => {
    active(signal, authority);
    if (target.scheme === 'htree') {
      const current = resolvers.servers();
      if (current.length !== options.configured.length || current.some((value, i) => value !== options.configured[i])) throw new ResourceError('blocked-by-policy');
    }
  };
  let transfers = 0, downloaded = 0;
  async function readVerified(hash: string) {
    let failure: ResourceErrorCode = 'not-found';
    let mismatch = false;
    for (const server of servers) {
      check();
      if (++transfers > 64) throw new ResourceError('quota-exceeded');
      let bytes: Uint8Array<ArrayBuffer>;
      const remaining = target.scheme === 'htree' ? 2 * RESOURCE_LIMITS.fileBytes - downloaded : RESOURCE_LIMITS.fileBytes;
      if (remaining <= 0) throw new ResourceError('too-large');
      try { bytes = await resolvers.https(resourceServerOrigin(server) + '/' + hash, signal, check, authority.nativeToken, remaining); }
      catch (error) { check(); failure = error instanceof ResourceError ? error.code : 'network-error'; continue; }
      check();
      if (bytes.length > remaining) throw new ResourceError('too-large');
      downloaded += bytes.length;
      const digest = await resolvers.sha256(bytes);
      check();
      if (digest === hash) return bytes;
      mismatch = true;
    }
    throw new ResourceError(mismatch ? 'decode-failed' : failure);
  }
  if (target.scheme === 'blossom') return readVerified(target.hash);
  if (!resolvers.decryptHashtree) throw new ResourceError('unsupported-scheme');
  const ports = {read:readVerified, decrypt:resolvers.decryptHashtree, active:check};
  if (target.kind === 'immutable') return readHashtree(target.reference, ports);
  let resolved: Awaited<ReturnType<typeof resolveHashtreeRoot>> | undefined;
  try {
    resolved = await resolveHashtreeRoot(target.reference, resolvers.query, signal, check);
    return await readHashtree(resolved, ports);
  } finally {
    resolved?.key?.fill(0);
    target.reference.secret?.fill(0);
  }
}
async function readReservedResource(signal: AbortSignal, authority: ResourceAuthority, active: Active, release: () => void,
  read: (signal: AbortSignal, extend: (remaining: number) => void) => Promise<ResourceBytes>, publish: (value: ResourceBytes) => ResourceBytes): Promise<ResourceBytes> {
  const scoped = new AbortController();
  const cancelURL = () => scoped.abort();
  signal.addEventListener('abort', cancelURL, { once: true });
  if (signal.aborted) cancelURL();
  let timeout = setTimeout(cancelURL, RESOURCE_LIMITS.urlMs);
  const work = read(scoped.signal, remaining => {
    active(scoped.signal, authority);
    clearTimeout(timeout);
    timeout = setTimeout(cancelURL, remaining);
  });
  const settled = work.then(body => {
    active(signal, authority); active(scoped.signal, authority);
    return publish(body);
  }).finally(release);
  // An uncooperative resolver retains its reservation until actual settlement.
  let abort!: () => void;
  const cancelled = new Promise<never>((_, reject) => { abort = () => reject(new ResourceError('timeout')); });
  scoped.signal.addEventListener('abort', abort, { once: true });
  try {
    if (scoped.signal.aborted) abort();
    const result = await Promise.race([settled, cancelled]);
    active(signal, authority); active(scoped.signal, authority);
    return result;
  } finally {
    clearTimeout(timeout);
    signal.removeEventListener('abort', cancelURL);
    scoped.signal.removeEventListener('abort', abort);
  }
}
function createSessionQuota(now: () => number) {
  let windowStart = now(), requests = 0, deliveredBytes = 0;
  function countURL(): void {
    const time = now();
    if (!Number.isFinite(time) || time < windowStart) throw new ResourceError('quota-exceeded');
    if (time - windowStart >= 60_000) { windowStart = time; requests = 0; }
    if (requests >= RESOURCE_LIMITS.perMinute) throw new ResourceError('quota-exceeded');
    requests++;
  }
  function charge(value: ResourceBytes): ResourceBytes {
    if (value.bytes.byteLength > RESOURCE_LIMITS.deliveredBytes - deliveredBytes) throw new ResourceError('quota-exceeded');
    deliveredBytes += value.bytes.byteLength;
    return Object.freeze({ ...value, bytes: new Uint8Array(value.bytes) });
  }
  return {countURL, charge};
}
function readScopedResource(resolvers: ResourceResolvers, captured: NativeRegistration, addresses: readonly string[], hash: string,
  release: () => void, signal: AbortSignal, authority: ResourceAuthority, active: Active, assertOwner: () => void,
  now: () => number, charge: (value: ResourceBytes) => ResourceBytes) {
  const read = resolvers.neighborhood;
  if (!captured.domains.includes('neighbor') || captured.fixture !== 'published' || !read) { release(); throw new ResourceError('blocked-by-policy'); }
  return readReservedResource(signal, authority, active, release, async (scoped, extend) => {
    let expires = now() + RESOURCE_LIMITS.urlMs;
    const check = () => {
      active(scoped, authority);
      if (now() >= expires) throw new ResourceError('timeout');
    };
    const body = await read(captured, addresses, hash, check, assertOwner, address => {
      check();
      if (!addresses.includes(address) || !authority.extendUpdate ||
          !resolvers.extendUpdate?.(authority.nativeToken, address, hash)) throw new ResourceError('blocked-by-policy');
      const remaining = authority.extendUpdate();
      expires = now() + remaining;
      extend(remaining);
    });
    check();
    if (await resolvers.sha256(body.bytes) !== hash) throw new ResourceError('decode-failed');
    const prepared=body.updateFile ? {bytes:body.bytes,mime:updateResourceMime(body.bytes),updateHash:hash}
      : await prepareResourceBytes(body.bytes, resolvers.rasterizeSvg);
    await body.revalidate();
    return {...prepared, revalidate: body.revalidate};
  }, charge);
}
function createSessionCache(process: ResourceProcess) {
  const entries = new Map<string, CacheEntry>();
  let size = 0;
  function drop(key: string | undefined): void {
    const entry = key === undefined ? undefined : entries.get(key);
    if (key === undefined || !entry) return;
    entries.delete(key);
    size -= entry.value.bytes.byteLength; process.cacheBytes -= entry.value.bytes.byteLength;
  }
  const evict = () => drop(entries.keys().next().value);
  return {
    evict,
    oldest: () => entries.values().next().value?.used ?? Infinity,
    clear() { process.cacheBytes -= size; size = 0; entries.clear(); },
    reuse(key: string | null): ResourceBytes | undefined {
      const entry = key === null ? undefined : entries.get(key);
      if (key === null || !entry) return;
      if (entry.storedAt !== undefined) {
        const age = Date.now() - entry.storedAt;
        // A clock moved backwards cannot prove that the response is recent.
        if (!(age >= 0 && age < WEB_CACHE_MS)) { drop(key); return; }
      }
      entries.delete(key); entry.used = ++process.revision; entries.set(key, entry);
      return entry.value;
    },
    store(key: string, value: ResourceBytes, expires: boolean): void {
      drop(key);
      // Wall time also advances while a sleeping device suspends the monotonic clock.
      entries.set(key, { value, used: ++process.revision, ...(expires ? { storedAt: Date.now() } : {}) });
      size += value.bytes.byteLength; process.cacheBytes += value.bytes.byteLength;
      while (size > RESOURCE_LIMITS.sessionCacheBytes || entries.size > RESOURCE_LIMITS.cacheEntries) evict();
      evictProcess(process);
    },
  };
}
function bindResourceSession(resolvers: ResourceResolvers, process: ResourceProcess, registration: NativeRegistration, assertOwner: () => void) {
  const { sessions, now } = process;
      const captured = Object.freeze({ ...registration, domains: Object.freeze([...registration.domains]) });
      const cache = createSessionCache(process);
      const pending = new Map<string, AbortController>();
      const seen = new RequestHistory(1024);
      const admission = process.scheduler.bind();
      let disposed = false;
      const {countURL, charge} = createSessionQuota(now);
      const active = (signal?: AbortSignal, authority?: ResourceAuthority): void => {
        if (disposed || signal?.aborted) throw new ResourceError('timeout');
        assertOwner(); authority?.assertActive();
      };
      const lifetime = { destroy() {
        if (disposed) return;
        disposed = true; admission.close(); for (const value of pending.values()) value.abort(); pending.clear();
        cache.clear(); sessions.delete(lifetime);
      }, evict: cache.evict, oldest: cache.oldest };
      sessions.add(lifetime);
      async function bytes(request: ResourceTarget, signal: AbortSignal, authority: ResourceAuthority): Promise<ResourceBytes> {
        active(signal, authority); countURL();
        const target = parseResourceURL(request.url);
        if (target.scheme === 'blossom' && target.neighborhoods) {
          const release = await admission.acquire(signal, () => active(signal, authority));
          return readScopedResource(resolvers, captured, target.neighborhoods, target.hash, release, signal,
            authority, active, assertOwner, now, charge);
        }
        if (target.scheme === 'htree' && captured.resourceProfile !== 'hashtree-read-v1') throw new ResourceError('unsupported-scheme');
        const usesStorageServers = target.scheme === 'blossom' || target.scheme === 'htree';
        const configured = usesStorageServers ? [...resolvers.servers()] : [];
        if (usesStorageServers && (!Array.isArray(configured) || configured.length === 0 || configured.length > RESOURCE_LIMITS.blossomServers)) {
          throw new ResourceError('blocked-by-policy');
        }
        // Never reuse a mutable pointer, a replaceable event or a previous NIP-05 name binding.
        const fresh = target.scheme === 'htree' && target.kind === 'mutable' ||
          target.scheme === 'nostr' && target.reference.startsWith('naddr1') ||
          target.scheme === 'https' && new URL(target.url).pathname === '/.well-known/nostr.json';
        const key = fresh ? null
          : target.scheme === 'blossom' ? 'blossom:sha256:' + target.hash : request.url;
        const hit = cache.reuse(key);
        if (hit) return charge(hit);
        const release = await admission.acquire(signal, () => active(signal, authority));
        try {
          active(signal, authority);
          if (usesStorageServers) {
            const current = resolvers.servers();
            if (current.length !== configured.length || configured.some((server, index) => server !== current[index])) {
              throw new ResourceError('blocked-by-policy');
            }
          }
          const admittedHit = cache.reuse(key);
          if (admittedHit) { const value = charge(admittedHit); release(); return value; }
        } catch (error) { release(); throw error; }
        return readReservedResource(signal, authority, active, release,
          async scoped => {
            const bytes = await resolve(resolvers, active, target, {configured, hints: request.servers}, scoped, authority);
            active(scoped, authority);
            return prepareResourceBytes(bytes, resolvers.rasterizeSvg, target.scheme === 'https');
          }, prepared => {
          const value = Object.freeze({bytes:new Uint8Array(prepared.bytes), mime:prepared.mime});
          const result = charge(value);
          // Explicit feed refreshes must pick up newly published episodes.
          if (key === null || prepared.mime === 'application/rss+xml' || prepared.mime === 'application/atom+xml') return result;
          cache.store(key, value, target.scheme === 'https');
          return result;
        });
      }
      return Object.freeze({ registration: captured, revoke: lifetime.destroy,
        execute: (request: ResourceRequest, authority: ResourceAuthority) => executeResource(request, authority, active, pending, seen, () => resourceInfo(resolvers.servers().length > 0, Boolean(resolvers.query), captured.resourceProfile === 'hashtree-read-v1' && Boolean(resolvers.decryptHashtree) && resolvers.servers().length > 0), now, bytes) });

}
type ResourceProcess = { sessions: Set<{ destroy(): void; evict(): void; oldest(): number }>; now: () => number;
  scheduler: ReturnType<typeof createResourceScheduler>; cacheBytes: number; revision: number };
function evictProcess(process: ResourceProcess): void {
  while (process.cacheBytes > RESOURCE_LIMITS.processCacheBytes) {
    const oldest = [...process.sessions].sort((a, b) => a.oldest() - b.oldest())[0];
    if (!oldest || oldest.oldest() === Infinity) throw new ResourceError('quota-exceeded');
    oldest.evict();
  }
}
export function createResourceService(resolvers: ResourceResolvers) {
  const process: ResourceProcess = { sessions: new Set(), now: resolvers.now ?? (() => performance.now()), scheduler: createResourceScheduler(), cacheBytes: 0, revision: 0 };
  return Object.freeze({
    bind: (registration: NativeRegistration, assertOwner: () => void) => bindResourceSession(resolvers, process, registration, assertOwner),
    revokeAll(): void { for (const session of process.sessions) session.destroy(); },
  });
}
