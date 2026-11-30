import {CryptoDigestAlgorithm, digestStringAsync} from 'expo-crypto';
import {parseQueryFilters, queryMatches, verifyQueryEvent, type QueryFilter} from '../network/relay-query-contract.ts';
import type {NativeRegistration} from '../runtime/capability-protocol.ts';
import type {IdentityTransition} from '../security/identity-transition.ts';
import {utf8Bytes} from '../storage/codec.ts';
import {neighborLink} from './native.ts';

type SignedEvent = ReturnType<typeof verifyQueryEvent>;
interface Subscription { session: string; filters: readonly QueryFilter[]; queue: SignedEvent[] }
const subscriptions = new Map<string, Map<string, Subscription>>();
let owner: {user: string; epoch: number; release(): void} | undefined;
let currentSession = '';
const recent = new Map<string, SignedEvent>();

function registrationKey(r: NativeRegistration) { return JSON.stringify([r.user, r.epoch, r.sessionId, r.generation]); }
export function revokeNeighbor(r: NativeRegistration) { subscriptions.delete(registrationKey(r)); }
function reset(session: string) { currentSession = session; recent.clear(); subscriptions.clear(); }
function endPair() { owner?.release(); owner = undefined; reset(''); }

// Pairing applies to the active account for exactly one foreground connection.
export function beginNeighborPair(transition: IdentityTransition) {
  endPair();
  const account = transition.sessionAuthority();
  account.assertActive();
  const stopAccount = transition.subscribe(() => {
    try { account.assertActive(); } catch { endPair(); void neighborLink.close().catch(() => {}); }
  });
  // Switching transports can report the previous transport closing before the new one starts.
  let started = false;
  const stopState = neighborLink.observeState(state => {
    if (state.phase === 'idle') {
      if (started) endPair();
      return;
    }
    started = true;
    if (state.phase === 'connected' && currentSession !== state.session) reset(state.session);
  });
  const stopPackets = neighborLink.observePacket(({session, packet}) => {
    if (!session || session !== currentSession || packet.length > 16_384) return;
    try {
      account.assertActive();
      const frame: unknown = JSON.parse(packet);
      if (!Array.isArray(frame) || frame.length !== 2 || frame[0] !== 'EVENT') return;
      const event = verifyQueryEvent(frame[1], [{}], 'live');
      if (JSON.stringify(event).includes('neighborhood:')) return;
      void neighborLink.acknowledge(session,event.id).catch(() => {});
      if (recent.has(event.id)) return;
      if (recent.size >= 64) recent.delete(recent.keys().next().value!);
      recent.set(event.id, event);
      for (const rows of subscriptions.values()) for (const row of rows.values()) {
        if (row.session === session && row.filters.some(filter => queryMatches(event, filter, 'live'))) {
          if (row.queue.length >= 32) row.queue.shift();
          row.queue.push(event);
        }
      }
    } catch { /* Ignore invalid or unsigned peer input. */ }
  });
  owner = {user:account.user, epoch:account.epoch, release() { stopAccount(); stopState(); stopPackets(); }};
}

export async function dispatchNeighbor(r: NativeRegistration, request: Record<string, unknown>, active: () => void, _title?: string): Promise<Record<string,unknown>> {
  active();
  if (r.fixture !== 'published' || !r.domains.includes('neighbor')) return {error:'denied'};
  if (request.type === 'neighbor.info') return {info:{features:['nearby'],services:[]}};
  const state = await neighborLink.status(); active();
  if (state.phase !== 'connected' || state.session !== currentSession || owner?.user !== r.user || owner.epoch !== r.epoch) {
    return request.type === 'neighbor.list' ? {neighborhoods:[]} : {error:'not-found'};
  }
  const digest = await digestStringAsync(CryptoDigestAlgorithm.SHA256, [state.session,r.user,r.publisher,r.appId].join('\u0000'));
  active();
  if (state.session !== currentSession || !owner) return {error:'not-found'};
  const address = 'neighborhood://' + digest;
  if (request.type === 'neighbor.list') return {neighborhoods:[{id:digest,name:'nearby',autoAccept:true,peers:1,reachable:1,address}]};
  if (!r.domains.includes('relay') || typeof request.subId !== 'string' || !request.subId || request.subId.length > 128) return {error:'denied'};
  const key = registrationKey(r), rows = subscriptions.get(key) ?? new Map<string, Subscription>();
  const sub = rows.get(request.subId);
  if (request.type === 'neighbor.close') { rows.delete(request.subId); if (!rows.size) subscriptions.delete(key); return {ok:true}; }
  if (request.type === 'neighbor.poll') {
    if (!sub || sub.session !== currentSession) return {error:'not-found'};
    const events: SignedEvent[] = []; let bytes = 0;
    while (sub.queue.length && bytes + utf8Bytes(JSON.stringify(sub.queue[0])) < 48_000) {
      const event = sub.queue.shift()!; events.push(event); bytes += utf8Bytes(JSON.stringify(event));
    }
    return {events};
  }
  if (request.type !== 'neighbor.subscribe' || request.address !== address || sub || rows.size >= 8 || (!rows.size && subscriptions.size >= 16)) return {error:'denied'};
  const filters = parseQueryFilters(request.filters);
  const queue = [...recent.values()].filter(event => filters.some(filter => queryMatches(event, filter, 'stored'))).slice(-32);
  rows.set(request.subId,{session:state.session,filters,queue}); subscriptions.set(key,rows);
  return {ok:true};
}
