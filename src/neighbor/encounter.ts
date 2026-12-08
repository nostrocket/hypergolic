import {hex} from '@scure/base';
import {getRandomValues} from 'expo-crypto';
import {getNeighborCatalog} from './catalog-native.ts';
import type {NeighborOwner} from './catalog-types.ts';
import {makeEncounterInvite, parseEncounterInvite} from './encounter-invite.ts';
import {encounter, encounterTicketToken, sendEncounterClaim} from './encounter-transport.ts';
import {connectedNeighbor} from './link-service.ts';
import {neighborLink} from './native.ts';

export {parseEncounterInvite};
export type {EncounterInvite} from './encounter-invite.ts';
export type {EncounterStatus} from './encounter-session.ts';
const randomKey = () => hex.encode(getRandomValues(new Uint8Array(32)));
export const subscribeEncounter = encounter.subscribe;
export const encounterStatus = encounter.status;
let preparation: {user:string} | undefined;

export function cancelEncounterInvite(owner:NeighborOwner) {
  if (preparation?.user === owner.user) preparation = undefined;
  encounter.cancel(owner.user);
}
function prepare(owner:NeighborOwner) {
  owner.assertActive();
  cancelEncounterInvite(owner);
  const generation = {user:owner.user};
  preparation = generation;
  return () => {
    owner.assertActive();
    if (preparation !== generation) throw Error('Invitation cancelled');
  };
}
export async function createEncounterInvite(owner:NeighborOwner, channelKey:string, deadline?:number) {
  const check = prepare(owner);
  const [catalog,issuer] = await Promise.all([getNeighborCatalog(), neighborLink.identityFingerprint(owner.user)]);
  check();
  const directory = await catalog.management(owner);
  check();
  const room = directory.rooms.find(item => item.channelKey === channelKey);
  if (!room || !directory.proximityAvailable) throw Error('Neighborhood unavailable');
  const invite = makeEncounterInvite(issuer, randomKey(), room.name, Date.now(), deadline);
  encounter.start(owner, invite, {role:'sender', channelKey});
  return invite;
}
export async function requestEncounterInvite(owner:NeighborOwner, uri:string):Promise<void> {
  const invite = parseEncounterInvite(uri);
  const check = prepare(owner);
  const local = await neighborLink.identityFingerprint(owner.user);
  check();
  if (local === invite.issuer) throw Error('This invitation is from this phone');
  const request = randomKey();
  const ticketToken = await encounterTicketToken(invite.uri, request);
  check();
  parseEncounterInvite(uri);
  encounter.start(owner, invite, {role:'receiver', request, ticketToken});
  // The native link may have reached connected while the camera or tag reader was open.
  const state = await neighborLink.status();
  check();
  if (state.phase === 'connected' && (state.transport === 'bluetooth' || state.transport === 'fips') && state.peerKey) {
    const peer = connectedNeighbor(owner, state.peerKey, state.session);
    if (peer && !peer.ephemeral) await sendEncounterClaim(peer.owner, peer.peerKey, peer.session);
  }
}
