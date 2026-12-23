import {immutableHashtreeReference, mutableHashtreeRoot, type HashtreeAddress} from './hashtree-reference.ts';
import {isNeighborhoodAddress} from '../neighbor/address.ts';
import { utf8Bytes } from '../storage/codec.ts';

export const RESOURCE_SPEC = 'ae5b9c64ab8a4d8909f288829a01e99d6bd713bc';
export const RESOURCE_LIMITS = Object.freeze({ fileBytes: 10 * 1024 * 1024, urls: 8, urlBytes: 8192,
  dataUrlBytes: 64 * 1024, blossomServers: 4, blossomHints: 16, blossomHintBytes: 512, sessionConcurrent: 2, processConcurrent: 4, perMinute: 60,
  sessionCacheBytes: 30 * 1024 * 1024, processCacheBytes: 50 * 1024 * 1024,
  deliveredBytes: 50 * 1024 * 1024, cacheEntries: 64, webCacheMs: 60_000, requestMs: 20_000, urlMs: 15_000,
  chunkBytes: 256 * 1024 });
export const RESOURCE_ERRORS = ['invalid-request', 'not-found', 'blocked-by-policy', 'timeout',
  'too-large', 'unsupported-scheme', 'decode-failed', 'network-error', 'quota-exceeded'] as const;
// NAP-Neighbor specifies this additional terminal reason for an admitted private address.
export type ResourceErrorCode = typeof RESOURCE_ERRORS[number] | 'revoked';
export class ResourceError extends Error {
  readonly code: ResourceErrorCode;
  constructor(code: ResourceErrorCode) { super(code); this.name = 'ResourceError'; this.code = code; }
}
export type ResourceTarget = Readonly<{ url: string; servers?: readonly string[] }>;
export type ResourceRequest = Readonly<{ type: 'resource.info'; id: string }> | Readonly<{ type: 'resource.cancel'; id: string }>
  | (Readonly<{ type: 'resource.bytes'; id: string }> & ResourceTarget)
  | Readonly<{ type: 'resource.bytesMany'; id: string; requests: readonly (ResourceTarget | Readonly<{url:string; error:ResourceErrorCode}>)[] }>;
export type ResourceBytes = Readonly<{ bytes: Uint8Array<ArrayBuffer>; mime: string; updateHash?:string; revalidate?: () => Promise<void> }>;
export type ResourceURL = Readonly<{ scheme: 'https'; url: string }>
  | Readonly<{ scheme: 'blossom'; hash: string; servers?: readonly string[]; neighborhoods?: readonly string[] }>
  | Readonly<{scheme: 'htree'} & HashtreeAddress>
  | Readonly<{ scheme: 'nostr'; reference: string }>
  | Readonly<{ scheme: 'data'; url: string }>;
const fail = (code: ResourceErrorCode = 'invalid-request'): never => { throw new ResourceError(code); };
function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.getPrototypeOf(value) !== Object.prototype) return fail();
  const descriptors = Object.getOwnPropertyDescriptors(value);
  if (Reflect.ownKeys(value).length !== Object.keys(descriptors).length ||
    Object.values(descriptors).some(field => !Object.hasOwn(field, 'value'))) return fail();
  return value as Record<string, unknown>;
}
function urlText(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0) return fail();
  if (utf8Bytes(value) > (value.startsWith('data:') ? RESOURCE_LIMITS.dataUrlBytes : RESOURCE_LIMITS.urlBytes)) return fail('too-large');
  return value;
}
/** Public wire only. Caller-supplied scope, fetch options and internal byte handles are rejected. */
export function parseResourceRequest(value: unknown): ResourceRequest {
  const data = record(value);
  if (typeof data.id !== 'string' || data.id.length === 0 || utf8Bytes(data.id) > 128) return fail();
  const keys = data.type === 'resource.bytes' ? ['type', 'id', 'url']
    : data.type === 'resource.bytesMany' ? ['type', 'id', Object.hasOwn(data, 'requests') ? 'requests' : 'urls'] : ['type', 'id'];
  const allowed = new Set(keys);
  if (data.type === 'resource.bytes') allowed.add('servers');
  if (keys.some(key => !Object.hasOwn(data, key)) || Object.keys(data).some(key => !allowed.has(key))) return fail();
  if (data.type === 'resource.info' || data.type === 'resource.cancel') return Object.freeze({ type: data.type, id: data.id });
  if (data.type === 'resource.bytes') return Object.freeze({ type: data.type, id: data.id, ...resourceTarget(data, urlText(data.url)) });
  if (data.type !== 'resource.bytesMany') return fail();
  const requests = Object.hasOwn(data, 'requests')
    ? boundedList(data.requests, RESOURCE_LIMITS.urls, value => {
      const item = record(value);
      if (!Object.hasOwn(item, 'url') || Object.keys(item).some(key => key !== 'url' && key !== 'servers')) return fail();
      if (typeof item.url !== 'string') return fail();
      try { return resourceTarget(item, item.url); }
      catch (error) {
        if (!(error instanceof ResourceError) || error.code === 'invalid-request') throw error;
        return Object.freeze({url:item.url, error:error.code});
      }
    })
    : boundedList(data.urls, RESOURCE_LIMITS.urls, url => typeof url === 'string' ? Object.freeze({url}) : fail());
  if (requests.length === 0) return fail();
  return Object.freeze({type: data.type, id: data.id, requests});
}

function boundedList<T>(value: unknown, max: number, parse: (item: unknown) => T): readonly T[] {
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype) return fail();
  if (value.length > max) return fail('too-large');
  if (Reflect.ownKeys(value).length !== value.length + 1) return fail();
  const items: T[] = [];
  for (let index = 0; index < value.length; index++) {
    const field = Object.getOwnPropertyDescriptor(value, String(index));
    if (!field || !Object.hasOwn(field, 'value')) return fail();
    items.push(parse(field.value));
  }
  return Object.freeze(items);
}

function resourceTarget(fields: Record<string, unknown>, url: string): ResourceTarget {
  if (!Object.hasOwn(fields, 'servers')) return Object.freeze({url});
  const servers = boundedList(fields.servers, RESOURCE_LIMITS.blossomHints, value => {
    const hint = urlText(value);
    if (utf8Bytes(hint) > RESOURCE_LIMITS.blossomHintBytes) return fail('too-large');
    return resourceServerOrigin(hint);
  });
  return Object.freeze({url, servers});
}
/** HTTPS destination preflight; native DNS/address pinning remains mandatory. */
export function publicResourceHttps(value: string): string {
  urlText(value);
  if (value !== value.trim() || /[\\\u0000-\u0020\u007f]/.test(value)) return fail('blocked-by-policy');
  let url: URL;
  try { url = new URL(value); } catch { return fail(); }
  if (value.slice(value.indexOf('://') + 3).split('/')[0]!.includes('@')) return fail('blocked-by-policy');
  if (url.protocol !== 'https:' || url.username !== '' || url.password !== '' || url.hash !== '') return fail('blocked-by-policy');
  assertPublicResourceHostname(url.hostname.toLowerCase());
  if (utf8Bytes(url.href) > RESOURCE_LIMITS.urlBytes) return fail('too-large');
  return url.href;
}

function assertPublicResourceHostname(host: string): void {
  if (host.length > 253 || !host.includes('.') || host.endsWith('.') || /(?:^|\.)(?:[0-9]+|0x[0-9a-f]*)$/.test(host) ||
    ['localhost', 'local', 'internal', 'home', 'home.arpa', 'lan', 'test', 'example', 'invalid', 'onion', 'arpa'].some(suffix => host === suffix || host.endsWith('.' + suffix)) ||
    host.split('.').some(label => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) fail('blocked-by-policy');
}

export function resourceServerOrigin(value: string): string {
  // Parse the literal origin before a browser or React Native URL parser can repair it.
  const match = /^https:\/\/([a-z0-9.-]+)(?::([0-9]{1,5}))?\/?$/i.exec(value);
  if (!match) return fail('blocked-by-policy');
  const hostname = match[1]!.toLowerCase();
  const port = match[2] === undefined ? 443 : Number(match[2]);
  if (port < 1 || port > 65535) return fail('blocked-by-policy');
  assertPublicResourceHostname(hostname);
  return 'https://' + hostname + (port === 443 ? '' : ':' + port);
}

function blossomURL(value: string): Extract<ResourceURL, {scheme: 'blossom'}> {
  const match = /^blossom:(?:sha256:([0-9a-f]{64})|([0-9a-f]{64})(?:\.[a-zA-Z0-9]{1,12})?)(?:\?([^#]*))?$/.exec(value);
  if (!match) return fail();
  const hash = (match[1] ?? match[2])!;
  const query = match[3];
  if (query === undefined) return Object.freeze({scheme: 'blossom', hash});
  const servers = new Set<string>();
  const neighborhoods = new Set<string>();
  let count = 0;
  // Split only once at '='. Decode each selected field independently on both engines.
  for (const field of query.split('&')) {
    const equals = field.indexOf('=');
    let name: string;
    try { name = decodeURIComponent(equals < 0 ? field : field.slice(0, equals)); } catch { continue; }
    if (name !== 'xs') continue;
    if (++count > RESOURCE_LIMITS.blossomHints) return fail('too-large');
    if (equals < 0) continue;
    let hint: string;
    const encoded = field.slice(equals + 1);
    try { hint = decodeURIComponent(encoded); }
    catch {
      // Preserve ignored malformed public hints without treating a broken private address as public.
      const scheme = encoded.split(/:|%3a/i, 1)[0]!;
      let name: string;
      try { name = decodeURIComponent(scheme); } catch { continue; }
      if (name.toLowerCase() === 'neighborhood') return fail('blocked-by-policy');
      continue;
    }
    if (/^neighborhood:/i.test(hint)) {
      if (!isNeighborhoodAddress(hint)) return fail('blocked-by-policy');
      neighborhoods.add(hint);
      continue;
    }
    if (!hint || utf8Bytes(hint) > RESOURCE_LIMITS.blossomHintBytes) continue;
    try { servers.add(resourceServerOrigin(hint.includes('://') ? hint : 'https://' + hint)); }
    catch { /* Invalid public discovery hints carry no routing authority. */ }
  }
  if (neighborhoods.size) return Object.freeze({scheme: 'blossom', hash, neighborhoods: Object.freeze([...neighborhoods])});
  return Object.freeze({scheme: 'blossom', hash, ...(servers.size ? {servers: Object.freeze([...servers])} : {})});
}

export function parseResourceURL(value: string): ResourceURL {
  urlText(value);
  if (value.startsWith('https:')) return Object.freeze({ scheme: 'https', url: publicResourceHttps(value) });
  if (value.startsWith('data:')) return Object.freeze({ scheme: 'data', url: value });
  if (value.startsWith('blossom:')) return blossomURL(value);
  if (value.startsWith('hashtree:') || value.startsWith('htree://nhash1') || value.startsWith('nhash1')) {
    try { return {scheme:'htree', kind:'immutable', reference:immutableHashtreeReference(value)}; }
    catch { return fail('decode-failed'); }
  }
  if (value.startsWith('htree://')) {
    try { return {scheme:'htree', kind:'mutable', reference:mutableHashtreeRoot(value)}; }
    catch { return fail('invalid-request'); }
  }
  if (value.startsWith('nostr:')) {
    const reference = value.slice(6);
    if (!/^(?:note|nevent|naddr)1[023456789acdefghjklmnpqrstuvwxyz]+$/.test(reference)) return fail('decode-failed');
    return Object.freeze({ scheme: 'nostr', reference });
  }
  return fail('unsupported-scheme');
}
export function resourceFailure(value: unknown, error: ResourceErrorCode): Readonly<Record<string, unknown> & {type: string; id: string}> | null {
  try {
    const data = record(value);
    if (typeof data.type !== 'string' || !['resource.info', 'resource.bytes', 'resource.bytesMany'].includes(data.type) ||
      typeof data.id !== 'string' || data.id.length === 0 || utf8Bytes(data.id) > 128) return null;
    return Object.freeze({ type: data.type + '.error', id: data.id, error });
  } catch { return null; }
}
export function resourceInfo(blossom = true, nostr = true, hashtree = false) {
  return Object.freeze({ schemes: Object.freeze(['https', 'blossom', 'nostr', 'data', 'htree', 'hashtree'].map(scheme =>
    Object.freeze({ scheme, enabled: scheme === 'blossom' ? blossom : scheme === 'nostr' ? nostr : (!['htree','hashtree'].includes(scheme) || hashtree) }))), maxBytes: RESOURCE_LIMITS.fileBytes, maxUrls: RESOURCE_LIMITS.urls });
}
