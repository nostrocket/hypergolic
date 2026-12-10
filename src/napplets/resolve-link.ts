import { decode } from 'nostr-tools/nip19';
import {isPublishedEventId, matchesPublishedAppKey, rootPublisher, snapshotEventId} from './published-identity.ts';

export type NappletCoordinate = Readonly<{
  kind: 35129;
  pubkey: string;
  identifier: string;
  /** Hints are validated but never used as lookup authority. */
  relayHints: readonly string[];
}>;
export type NappletSnapshot = Readonly<{kind:5129;eventId:string;pubkey?:string}>;
export type NappletRoot = Readonly<{kind:15129;pubkey:string;identifier:'';relayHints:readonly string[]}>;
export type NappletReference = NappletCoordinate | NappletSnapshot | NappletRoot;

export class NappletLinkError extends Error {
  readonly code = 'INVALID_NAPPLET_LINK';
  constructor() { super('Invalid napplet link'); this.name = 'NappletLinkError'; }
}

const fail = (): never => { throw new NappletLinkError(); };
const HEX64 = /^[0-9a-f]{64}$/;
const DNS_LABEL = /^(?=.{1,63}$)[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/i;
const MAX_LINK_CHARS = 8192;
const MAX_IDENTIFIER_BYTES = 255;

function validPublicWssRelay(value: string): boolean {
  const url = new URL(value);
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  if (url.protocol !== 'wss:' || url.username || url.password || url.hash || url.search || url.pathname !== '/' ||
      !host.includes('.') || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') ||
      host.endsWith('.internal') || host.endsWith('.test') || host.endsWith('.invalid') || host.endsWith('.example')) return false;
  if (/^(?:\d{1,3}\.){3}\d{1,3}$/.test(host) || host.includes(':')) return false;
  return host.split('.').every(label => DNS_LABEL.test(label));
}

export function isNappletIdentifier(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.trim() === value &&
    !/[\u0000-\u001f\u007f]/.test(value) && new TextEncoder().encode(value).byteLength <= MAX_IDENTIFIER_BYTES;
}

/** Accepts lowercase NIP-19 coordinates regardless of valid TLV field ordering. */
function resolveAddress(input: unknown): NappletCoordinate | NappletRoot {
  if (typeof input !== 'string' || input.length > MAX_LINK_CHARS) return fail();
  const encoded = input.startsWith('nostr:') ? input.slice(6) : input;
  if (!encoded.startsWith('naddr1') || encoded !== encoded.toLowerCase()) return fail();
  try {
    const decoded = decode(encoded);
    if (decoded.type !== 'naddr') return fail();
    const { kind, pubkey, identifier, relays = [] } = decoded.data;
    if (!HEX64.test(pubkey) ||
        !Array.isArray(relays) || !relays.every(relay => typeof relay === 'string' && validPublicWssRelay(relay))) return fail();
    if (kind === 15129 && identifier === '') return Object.freeze({kind, pubkey, identifier:'', relayHints:Object.freeze([...relays])});
    if (kind !== 35129 || !isNappletIdentifier(identifier)) return fail();
    return Object.freeze({ kind: 35129, pubkey, identifier, relayHints: Object.freeze([...relays]) });
  } catch { return fail(); }
}

export function referenceForPublishedPin(pubkey: string, appId: string, eventId: string): NappletReference {
  if (!isPublishedEventId(pubkey) || !isPublishedEventId(eventId) || !matchesPublishedAppKey(appId,eventId,pubkey)) return fail();
  if (snapshotEventId(appId)) return {kind:5129,pubkey,eventId};
  if (rootPublisher(appId)) return {kind:15129,pubkey,identifier:'',relayHints:[]};
  if (!isNappletIdentifier(appId)) return fail();
  return {kind:35129,pubkey,identifier:appId,relayHints:[]};
}

/** Existing discovery and recommendation surfaces accept named coordinates only. */
export function resolveNappletLink(input: unknown): NappletCoordinate {
  const coordinate = resolveAddress(input);
  return coordinate.kind === 35129 ? coordinate : fail();
}

/** Snapshot links select one immutable event. Their hints do not select peers. */
export function resolvePublishedReference(input: unknown): NappletReference {
  if (typeof input !== 'string' || input.length > MAX_LINK_CHARS) return fail();
  const encoded = input.startsWith('nostr:') ? input.slice(6) : input;
  if (!encoded.startsWith('nevent1')) return resolveAddress(input);
  if (encoded !== encoded.toLowerCase()) return fail();
  try {
    const decoded = decode(encoded);
    if (decoded.type !== 'nevent') return fail();
    const {id,author,kind} = decoded.data;
    if (!isPublishedEventId(id) || (author !== undefined && !isPublishedEventId(author)) ||
        (kind !== undefined && kind !== 5129)) return fail();
    return Object.freeze({kind:5129,eventId:id,...(author === undefined ? {} : {pubkey:author})});
  } catch { return fail(); }
}
