import {CryptoDigestAlgorithm, digestStringAsync} from 'expo-crypto';
import type {NostrEvent} from 'nostr-tools/pure';
import {verifyQueryEvent} from '../network/relay-query-contract.ts';
import type {IdentityTransition} from '../security/identity-transition.ts';
import type {ContentTarget} from './catalog-content.ts';
import {getNeighborCatalog} from './catalog-native.ts';
import {NEARBY, type NeighborOwner} from './catalog-types.ts';
import {announce, receiveControl, type ConnectedPeer} from './control.ts';
import {encounterMatchesPeer, sendEncounterClaim, receiveEncounter, encounterDisconnected} from './encounter-transport.ts';
import {closePeerContent, receivePeerContent} from './peer-content.ts';
import {neighborLink, type NeighborLinkState, type NeighborPacket, type NeighborPublished} from './native.ts';
import {incomingNeighborUpdate, notifyUpdateAvailability, observePublishedUpdates, offerNeighborUpdates, retireUpdatePeer} from './update-runtime.ts';
import {refreshDestinations} from './publication-routes.ts';

type Incoming = (user: string, target: ContentTarget, event: NostrEvent) => void;
type Pair = {
  owner: NeighborOwner; connected: Map<string, ConnectedPeer>; stop: (() => void)[];
  roomRelay?: {session:string; peerKey:string; wireKey:string};
  ready: Promise<void>; packets: Promise<void>; queued: number; active: boolean; started: boolean;
};
let current: Pair | undefined;
const settings = new Set<() => void>();
const arrivals = new Set<Incoming>();
observePublishedUpdates((user,channelKey,event)=>{
  for (const listener of arrivals) listener(user,{channelKey},event);
});
function changed() { for (const listener of settings) listener(); }
export function subscribeNearbySettings(listener: () => void) {
  settings.add(listener); return () => { settings.delete(listener); };
}
export function observeNeighborEvents(listener: Incoming) {
  arrivals.add(listener); return () => { arrivals.delete(listener); };
}
export function connectedNeighbor(owner: NeighborOwner, peerKey: string, session: string) {
  owner.assertActive();
  if (current?.owner.user !== owner.user) return undefined;
  const peer = current.connected.get(session);
  if (!peer || peer.peerKey !== peerKey) return undefined;
  return {...peer, owner:{user:owner.user, assertActive() {
    owner.assertActive();
    peer.owner.assertActive();
    if (current?.connected.get(session) !== peer) throw Error('revoked');
  }}};
}
export async function nearbyReady(user: string) {
  const pair = current;
  if (pair?.owner.user === user) await pair.ready;
}
export async function refreshNearbyConnections(owner: NeighborOwner) {
  owner.assertActive();
  const catalog = await getNeighborCatalog();
  await refreshDestinations(catalog, owner.user);
  if (current?.owner.user === owner.user) {
    await Promise.all([...current.connected.values()].map(async peer => { await announce(catalog,peer).catch(()=>{}); offerNeighborUpdates(catalog,peer,true); }));
  }
  notifyUpdateAvailability();
  changed();
}
function end(pair: Pair) {
  if (!pair.active) return;
  pair.active = false;
  if (current === pair) current = undefined;
  for (const stop of pair.stop) stop();
  if (pair.roomRelay) {
    const {peerKey,session}=pair.roomRelay;
    void getNeighborCatalog().then(catalog=>catalog.retireLink(pair.owner.user,peerKey,session)).catch(()=>{});
  }
  for (const peer of pair.connected.values()) {
    encounterDisconnected(pair.owner.user, peer.session);
    closePeerContent(peer.session);
    retireUpdatePeer(peer.session);
    void getNeighborCatalog().then(catalog => catalog.retireLink(pair.owner.user, peer.peerKey, peer.session)).catch(() => {});
  }
  pair.connected.clear();
  changed();
}
async function connect(pair: Pair, state: NeighborLinkState) {
  if (!pair.active || pair.connected.has(state.session) || pair.roomRelay) return;
  if (state.roomKey !== undefined || state.roomName !== undefined) {
    if (state.transport !== 'fips' || !neighborLink.supportsMycoRoom() || !state.session || !state.peerKey ||
        !state.roomKey || !state.roomName || pair.connected.size) return;
    const catalog=await getNeighborCatalog();
    await catalog.connectRoomRelay(pair.owner,state.peerKey,state.session,state.roomKey,state.roomName);
    if (!pair.active) {
      await catalog.retireLink(pair.owner.user,state.peerKey,state.session);
      return;
    }
    pair.roomRelay={session:state.session,peerKey:state.peerKey,wireKey:state.roomKey};
    changed();
    return;
  }
  const ephemeral = state.transport === 'wifi';
  const peerKey = ephemeral
    ? await digestStringAsync(CryptoDigestAlgorithm.SHA256, 'neighbor-lan|' + state.session)
    : state.peerKey;
  if (!state.session || !peerKey || !/^[a-f0-9]{64}$/.test(peerKey)) return;
  if (!ephemeral && !encounterMatchesPeer(pair.owner, peerKey)) {
    await neighborLink.closeSession(state.session);
    return;
  }
  const catalog = await getNeighborCatalog();
  pair.owner.assertActive();
  const peer = {owner: pair.owner, peerKey, session: state.session, ephemeral};
  pair.connected.set(state.session, peer);
  try {
    await catalog.setLink(pair.owner, peerKey, ephemeral ? 'local' : 'proximity', undefined,
      {session: state.session, ephemeral, nearby: true});
  } catch (error) { pair.connected.delete(state.session); throw error; }
  pair.owner.assertActive();
  changed();
  if (!ephemeral) await sendEncounterClaim(pair.owner, peerKey, state.session);
  await announce(catalog, peer);
  offerNeighborUpdates(catalog,peer);
}
async function receive(pair: Pair, {session, packet}: NeighborPacket) {
  if (pair.roomRelay?.session===session) {
    const relay=pair.roomRelay;
    const frame:unknown=JSON.parse(packet);
    if (!Array.isArray(frame) || frame.length!==4 || frame[0]!=='EVENT' ||
        frame[1]!==relay.wireKey || frame[2]!=='neighborhood') return;
    const catalog=await getNeighborCatalog();
    const room=await catalog.incomingRoute(pair.owner,relay.peerKey,session,relay.wireKey);
    const event=verifyQueryEvent(frame[3],[{}],'live');
    const target={channelKey:room.channelKey};
    const fresh=await catalog.content.putEvent(pair.owner,target,event,relay);
    pair.owner.assertActive();
    if (fresh) for (const listener of arrivals) listener(pair.owner.user,target,event);
    return;
  }
  const peer = pair.connected.get(session);
  if (!peer) return;
  peer.owner.assertActive();
  const catalog = await getNeighborCatalog();
  let frame: unknown = JSON.parse(packet);
  if (!Array.isArray(frame)) return;
  if (frame.length === 2 && frame[0] === 'CONTROL') {
    const record = frame[1];
    if (!record || typeof record !== 'object' || Array.isArray(record)) return;
    if (await receiveEncounter(catalog, peer, record)) { changed(); return; }
    if (await receivePeerContent(catalog, peer, record)) return;
    await receiveControl(catalog, peer, record);
    if (record.type === 'channels') offerNeighborUpdates(catalog,peer);
    changed();
    return;
  }
  if (peer.ephemeral && frame.length === 2 && frame[0] === 'EVENT') frame = ['EVENT', NEARBY, 'neighborhood', frame[1]];
  if (!Array.isArray(frame) || frame.length !== 4 || frame[0] !== 'EVENT') return;
  const [,wireKey,scope,raw] = frame;
  if (typeof wireKey !== 'string' || (scope !== 'neighborhood' && scope !== 'peer')) return;
  const room = await catalog.incomingRoute(peer.owner, peer.peerKey, session, wireKey);
  const target = {channelKey: room.channelKey, ...(scope === 'peer' ? {peerKey: peer.peerKey} : {})};
  const event = verifyQueryEvent(raw, [{}], 'live');
  const fresh = await catalog.content.putEvent(peer.owner, target, event, peer);
  peer.owner.assertActive();
  if (fresh) for (const listener of arrivals) listener(peer.owner.user, target, event);
  if (scope === 'neighborhood') incomingNeighborUpdate(catalog,peer,wireKey,event);
  await neighborLink.acknowledge(session, wireKey, scope, event.id);
  if (!fresh) return;
  const targets = await catalog.forwardPeers(peer.owner, peer.peerKey, session, wireKey, scope === 'peer');
  const serialized=JSON.stringify(event);
  await Promise.all(targets.map(destination=>{
    peer.owner.assertActive();
    return neighborLink.forward(destination.session,wireKey,'neighborhood',serialized).catch(()=>{});
  }));
}

async function recordPublished(pair: Pair, receipt: NeighborPublished) {
  const relay=pair.roomRelay;
  const fromRelay=relay?.session===receipt.session;
  if (fromRelay && (receipt.wireKey!==relay.wireKey || receipt.scope!=='neighborhood')) return;
  const peer = fromRelay ? {...relay,owner:pair.owner} : pair.connected.get(receipt.session);
  if (!peer || peer.peerKey !== receipt.peerKey || peer.owner.user !== receipt.user ||
      !['peer', 'neighborhood'].includes(receipt.scope)) return;
  const catalog = await getNeighborCatalog();
  const room = await catalog.incomingRoute(peer.owner, peer.peerKey, peer.session, receipt.wireKey);
  const target = {channelKey: room.channelKey, ...(receipt.scope === 'peer' ? {peerKey: peer.peerKey} : {})};
  const event = verifyQueryEvent(JSON.parse(receipt.event), [{}], 'live');
  if (event.pubkey !== peer.owner.user) return;
  if (await catalog.content.putEvent(peer.owner, target, event)) {
    peer.owner.assertActive();
    for (const listener of arrivals) listener(peer.owner.user, target, event);
  }
}
export function beginNeighborPair(transition: IdentityTransition) {
  if (current) end(current);
  const account = transition.sessionAuthority();
  account.assertActive();
  const pair: Pair = {owner: {user: account.user, assertActive() {
    account.assertActive();
    if (!pair.active || current !== pair) throw Error('revoked');
  }}, connected: new Map(), stop: [], ready: Promise.resolve(), packets: Promise.resolve(),
    queued: 0, active: true, started: false};
  current = pair;
  pair.stop.push(transition.subscribe(() => {
    try { account.assertActive(); }
    catch { end(pair); void neighborLink.close().catch(() => {}); }
  }));
  pair.stop.push(neighborLink.observeState(state => {
    if (state.phase === 'idle') { if (pair.started) end(pair); return; }
    pair.started = true;
    if (state.phase !== 'connected') return;
    pair.ready = pair.ready.then(() => connect(pair, state)).catch(() => {});
  }));
  pair.stop.push(neighborLink.observePublished(receipt => {
    if (!pair.active || typeof receipt.event !== 'string' || receipt.event.length > 65_536) return;
    void pair.ready.then(() => recordPublished(pair, receipt)).catch(() => {});
  }));
  pair.stop.push(neighborLink.observePacket(packet => {
    if (!pair.active || !packet.session || packet.packet.length > 32_768 || pair.queued >= 128) return;
    pair.queued++;
    const established = pair.ready;
    pair.packets = pair.packets.then(async () => {
      await established;
      if (pair.active) await receive(pair, packet);
    }).catch(() => {}).finally(() => { pair.queued--; });
  }));
}
