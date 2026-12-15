import {rootAppKey} from '../napplets/published-identity.ts';
import {isNappletIdentifier, type NappletCoordinate, type NappletRoot} from '../napplets/resolve-link.ts';
import {verifyManifest} from '../napplets/verified-artifact.ts';
import type {NappletDescriptor} from '../shell/workspace.ts';

export const UPDATE_KINDS = [15129, 35129] as const;
export const isUpdateKind = (kind:unknown) => kind === 15129 || kind === 35129;

export function updateSlot(input:unknown): NappletCoordinate | NappletRoot | undefined {
  if (!input || typeof input !== 'object' || !('kind' in input) || !('pubkey' in input) ||
      typeof input.pubkey !== 'string' || !('tags' in input) || !Array.isArray(input.tags)) return;
  const names = input.tags.filter(tag => Array.isArray(tag) && tag[0] === 'd');
  if (input.kind === 15129 && names.length === 0) {
    return {kind:15129, pubkey:input.pubkey, identifier:'', relayHints:[]};
  }
  if (input.kind === 35129 && names.length === 1 && names[0].length === 2 && isNappletIdentifier(names[0][1])) {
    return {kind:35129, pubkey:input.pubkey, identifier:names[0][1], relayHints:[]};
  }
}

export function matchesUpdateSlot(pin:NappletDescriptor, slot:NappletCoordinate | NappletRoot): boolean {
  const appId = slot.kind === 15129 ? rootAppKey(slot.pubkey) : slot.identifier;
  return pin.source === 'published' && pin.publisher === slot.pubkey && pin.appId === appId;
}

export const updateSlotKey = (slot:NappletCoordinate | NappletRoot) =>
  JSON.stringify([slot.kind, slot.pubkey, slot.identifier]);

export async function verifyUpdateManifest(event:unknown) {
  const slot = updateSlot(event);
  if (!slot || JSON.stringify(event).toLowerCase().includes('neighborhood:')) throw Error('invalid');
  const manifest = await verifyManifest(slot,event);
  if (manifest.format !== 'nip-5d') throw Error('unsupported');
  return manifest;
}
