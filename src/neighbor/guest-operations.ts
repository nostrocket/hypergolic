import type {NativeRegistration} from '../runtime/capability-protocol.ts';
import type {NeighborCatalog} from './catalog.ts';
import {NeighborError, type NeighborScope, type NeighborOffer} from './catalog-types.ts';
import {neighborReview} from './management-review.ts';
import type {NeighborRequest} from './wire.ts';

const permissions: Readonly<Record<Exclude<keyof NeighborOffer,'services'>, string>> = {
  relayRead: 'Read neighborhood events', relayWrite: 'Send neighborhood events',
  relayOwn: 'Read events you keep outside this neighborhood',
  blobRead: 'Fetch neighborhood files', blobWrite: 'Upload neighborhood files',
  blobOwn: 'Fetch files you keep outside this neighborhood',
};
function offerDescription(offer: NeighborOffer) {
  const lines = (Object.keys(permissions) as (keyof typeof permissions)[])
    .flatMap(key => offer[key] ? [permissions[key]] : []);
  lines.push(...(offer.services ?? []));
  return lines.length ? lines.join('\n') : 'All event and file sharing will be off.';
}

export async function runNeighborOperation(catalog: NeighborCatalog, request: NeighborRequest,
  origin: NativeRegistration, scope: NeighborScope, title = origin.appId): Promise<Record<string, unknown>> {
  const ask = (heading: string, description: string, action: string) =>
    neighborReview.ask(origin, title, {title: heading, description, action}, scope.assertActive);
  switch (request.type) {
    case 'neighbor.info':
      return {info: {features: [...(catalog.proximityAvailable ? ['nearby'] : []), 'create', 'invite', 'leave', 'offer', 'mute', 'napplet-updates'], services: []}};
    case 'neighbor.list': return {neighborhoods: await catalog.list(scope)};
    case 'neighbor.peers': return {peers: await catalog.peers(scope, request.neighborhood)};
    case 'neighbor.create': {
      const join = request.request.autoAccept === true;
      if (join && request.request.name === 'nearby') throw new NeighborError('unsupported');
      const action = join ? 'Join neighborhood' : 'Create neighborhood';
      const reason = join ? 'Paired peers carrying the same name can join automatically.' : 'You choose which peer connections carry it.';
      if (!await ask(action, request.request.name + '\n' + reason, action)) throw new NeighborError('cancelled');
      return {neighborhood: await catalog.create(scope, request.request)};
    }
    case 'neighbor.leave': {
      const {neighborhood} = await catalog.preview(scope, request.neighborhood);
      if (!await ask('Leave neighborhood?', 'Stop carrying ' + neighborhood.name + ' on all of your connections.', 'Leave neighborhood')) throw new NeighborError('cancelled');
      await catalog.leave(scope, request.neighborhood);
      return {};
    }
    case 'neighbor.setOffer': {
      const {neighborhood} = await catalog.preview(scope, request.neighborhood);
      if (!neighborhood.offer) throw new NeighborError('unsupported');
      if (!await ask('Change sharing?', neighborhood.name + '\n' + offerDescription(request.offer), 'Save sharing')) throw new NeighborError('cancelled');
      return {offer: await catalog.setOffer(scope, request.neighborhood, request.offer)};
    }
    case 'neighbor.invite': {
      const {neighborhood} = await catalog.preview(scope, request.neighborhood);
      if (!neighborhood.offer) throw new NeighborError('unsupported');
      const eligible = await catalog.inviteChoices(scope, request.neighborhood, request.candidates);
      const suggested = new Set(request.candidates);
      const choices = eligible.map((peer, index) => ({id: peer.id, name: peer.name ?? 'Paired phone ' + (index + 1),
        selected: suggested.has(peer.id)}));
      const selected = await neighborReview.ask(origin, title, {title: 'Invite peers', action: 'Send invitation',
        description: choices.length ? 'Choose who to invite to ' + neighborhood.name + '.' : 'Pair a phone in Nearby to invite someone to ' + neighborhood.name + '.', choices}, scope.assertActive);
      if (!selected || !selected.length) return {result: {status: 'cancelled'}};
      return {result: await catalog.invite(scope, request.neighborhood, [...selected])};
    }
    case 'neighbor.mute':
      await catalog.mute(scope, request.neighborhood, request.author, request.muted);
      return {};
  }
}
