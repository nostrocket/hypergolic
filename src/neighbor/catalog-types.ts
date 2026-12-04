import type {TrustedApp, TrustedUser} from '../storage/ports.ts';

export type NeighborScope = TrustedApp;
export type NeighborOwner = TrustedUser;
export type LinkClass = 'proximity' | 'local' | 'internet';
export type NeighborCode = 'unsupported' | 'denied' | 'cancelled' | 'not found' | 'invalid';
export class NeighborError extends Error {
  readonly code: NeighborCode;
  constructor(code: NeighborCode) { super(code); this.code = code; }
}
export function reject(code: NeighborCode): never {throw new NeighborError(code);}

const flags = ['relayRead', 'relayWrite', 'relayOwn', 'blobRead', 'blobWrite', 'blobOwn'] as const;
export type NeighborOffer = Record<(typeof flags)[number], boolean> & {services?: string[]};
export const defaultOffer = (): NeighborOffer => ({
  relayRead: true, relayWrite: true, relayOwn: false, blobRead: false, blobWrite: false, blobOwn: false,
});
export function validName(value: unknown): string {
  if (typeof value !== 'string' || !value.trim() || value.length > 128 || /[\u0000-\u001f\u007f]/u.test(value)) reject('invalid');
  return value;
}
export function hexKey(value: unknown): string {
  if (typeof value !== 'string' || !/^[0-9a-f]{64}$/.test(value)) reject('invalid');
  return value;
}
export function parseOffer(value: unknown, services?: readonly string[]): NeighborOffer {
  if (!value || typeof value !== 'object' || Array.isArray(value)) reject('invalid');
  const offer = value as Record<string, unknown>;
  const result = defaultOffer();
  for (const key of flags) {
    const flag = offer[key];
    if (typeof flag !== 'boolean') reject('invalid');
    result[key] = flag;
  }
  if ('services' in offer) {
    const allowedServices = services && new Set(services);
    if (!Array.isArray(offer.services) || offer.services.length > 32 || offer.services.some(s => typeof s !== 'string' || validName(s) !== s || (allowedServices && !allowedServices.has(s)))) reject('invalid');
    result.services = [...new Set<string>(offer.services)];
  }
  return result;
}
export function widensOffer(current: NeighborOffer, next: NeighborOffer): boolean {
  const services = new Set(current.services);
  return flags.some(k => next[k] && !current[k]) || (next.services ?? []).some(s => !services.has(s));
}

export interface Neighborhood {
  id: string; name: string; autoAccept: boolean; peers: number; reachable: number; address: string; offer?: NeighborOffer;
}
export interface NeighborPeer {
  id: string; name?: string; reachable: boolean; link?: LinkClass; services: string[]; address?: string;
}
export type NeighborEvent =
  | {type: 'neighborhood'; change: 'added'|'removed'|'changed'; neighborhood: string}
  | {type: 'peer'; change: 'added'|'removed'|'reachable'|'unreachable'|'changed'; neighborhood: string; peer: string};
export type CatalogChange = {type:'neighborhood'; change:'added'|'removed'|'changed'; channelKey:string}
  | {type:'peer'; change:'added'|'removed'|'reachable'|'unreachable'|'changed'; channelKey:string; peerKey:string};
export interface NeighborInvitation {wireKey:string; name:string; autoAccept:boolean}
export interface RoomRecord extends NeighborInvitation {
  channelKey:string; relayOwnRevision?:string; blobOwnRevision?:string;
  shareUpdates?:boolean; getUpdates?:boolean; offer:NeighborOffer; muted:string[]; carriers:string[];
}
export interface PeerRecord {peerKey:string; name?:string; nickname?:string; offers:Record<string, NeighborOffer>}
export interface Ticket extends NeighborInvitation {peerKey:string; token:string}
export interface StoredCatalog {
  namespace:string; nearby:RoomRecord; nearbyEnabled:boolean; rooms:RoomRecord[]; peers:PeerRecord[];
  outgoing:Ticket[]; incoming:Ticket[]; replies:(Ticket & {accepted:boolean})[];
}
export interface CatalogState extends StoredCatalog {readonly proximityAvailable:boolean}
export interface NeighborSession {session:string; link:LinkClass; ephemeral:boolean; name?:string; nearby:boolean}
export interface Route {
  channelKey:string; wireKey:string; conversationName?:string; peerKey?:string; offer:NeighborOffer; muted:string[];
  peers:{peerKey:string; session:string; link:LinkClass; offer?:NeighborOffer}[];
}
export const NEARBY = 'nearby';
export function initialCatalog(random: () => string): StoredCatalog {
  return {namespace:random(), nearby:{channelKey:random(),wireKey:NEARBY,name:NEARBY,autoAccept:true,carriers:[],offer:{...defaultOffer(),blobRead:true,blobWrite:true},muted:[]},
    nearbyEnabled:true, rooms:[], peers:[], outgoing:[], incoming:[], replies:[]};
}
