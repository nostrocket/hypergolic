import type {NeighborCatalog} from './catalog.ts';
import {hexKey, parseOffer, validName, type NeighborOwner} from './catalog-types.ts';
import {neighborLink} from './native.ts';

export interface ConnectedPeer {owner: NeighborOwner; peerKey: string; session: string; ephemeral: boolean}
export async function announce(catalog: NeighborCatalog, peer: ConnectedPeer) {
  if (peer.ephemeral) return;
  const {owner, peerKey, session} = peer;
  const [rooms, pending] = await Promise.all([
    catalog.channelsForPeer(owner, peerKey, session),
    catalog.pendingForPeer(owner, peerKey, session),
  ]);
  const frames = [
    {type:'channels', entries:rooms},
    ...pending.invitations.map(({token, wireKey, name, autoAccept}) => ({type:'invite', token, wireKey, name, autoAccept})),
    ...pending.replies.map(({token, accepted}) => ({type:'decision', token, accepted})),
  ];
  // A peer must receive the channel announcement before its invitations and decisions.
  await frames.reduce((prior,frame) => prior.then(async () => {
    owner.assertActive();
    await neighborLink.control(session, frame);
  }), Promise.resolve());
}

export async function receiveControl(catalog: NeighborCatalog, peer: ConnectedPeer, payload: Record<string, unknown>) {
  if (peer.ephemeral) return;
  const {owner, peerKey, session} = peer;
  switch (payload.type) {
    case 'channels': {
      if (!Array.isArray(payload.entries) || payload.entries.length > 64) throw Error('invalid');
      const rooms = payload.entries.map((entry: unknown) => {
        if (!entry || typeof entry !== 'object' || !('wireKey' in entry) || !('offer' in entry)) throw Error('invalid');
        return {wireKey: hexKey(entry.wireKey), offer: parseOffer(entry.offer)};
      });
      await catalog.receiveChannels(owner, peerKey, session, rooms);
      break;
    }
    case 'invite': {
      if (typeof payload.autoAccept !== 'boolean') throw Error('invalid');
      await catalog.receiveInvite(owner, peerKey, session, {token: hexKey(payload.token), wireKey: hexKey(payload.wireKey),
        name: validName(payload.name), autoAccept: payload.autoAccept});
      break;
    }
    case 'decision': {
      if (typeof payload.accepted !== 'boolean') throw Error('invalid');
      const token = hexKey(payload.token);
      await catalog.receiveAcceptance(owner, peerKey, session, token, payload.accepted);
      owner.assertActive();
      await neighborLink.control(session, {type: 'receipt', token});
      await announce(catalog, peer);
      break;
    }
    case 'receipt':
      await catalog.acknowledgeReply(owner, peerKey, session, hexKey(payload.token));
      break;
  }
}
