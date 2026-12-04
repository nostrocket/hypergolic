import {announce, type ConnectedPeer} from './control.ts';
import {hexKey, type NeighborOwner} from './catalog-types.ts';
import type {NeighborCatalog} from './catalog.ts';
import {EncounterSession} from './encounter-session.ts';
import {neighborLink} from './native.ts';

export const encounter = new EncounterSession();
export function encounterMatchesPeer(owner:NeighborOwner, peerKey:string) {
  return encounter.matchesPeer(owner.user, peerKey);
}
export function encounterDisconnected(user:string, session:string) {
  encounter.disconnected(user, session);
}
export async function sendEncounterClaim(owner:NeighborOwner, peerKey:string, session:string) {
  owner.assertActive();
  const claim = encounter.claim(owner.user, peerKey, session);
  if (!claim) return;
  try { await neighborLink.control(session, claim); }
  catch { encounter.finishClaim(owner.user, peerKey, session, claim.request, 'unconfirmed'); }
}

// Only called for a live, mutually approved Bluetooth peer. No napplet or public route can redeem a code.
export async function receiveEncounter(catalog:NeighborCatalog, peer:ConnectedPeer, frame:Record<string,unknown>) {
  if (frame.type !== 'encounterClaim' && frame.type !== 'encounterResult') return false;
  if (peer.ephemeral) return true;
  const {owner,peerKey,session} = peer;
  owner.assertActive();
  const request = hexKey(frame.request);
  if (frame.type === 'encounterResult') {
    if (typeof frame.accepted === 'boolean') encounter.finishClaim(owner.user, peerKey, session, request, frame.accepted ? 'received' : 'rejected');
    return true;
  }
  const accepted = await encounter.redeem(owner, frame.invite, (lease, channelKey) =>
    catalog.inviteManaged(lease, channelKey, peerKey, session), peerKey);
  // The catalog owns the pending invitation after redemption, including retries on reconnect.
  if (accepted) await announce(catalog, peer);
  owner.assertActive();
  await neighborLink.control(session, {type:'encounterResult', request, accepted});
  return true;
}
