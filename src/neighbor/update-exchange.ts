import type {NostrEvent} from 'nostr-tools/pure';
import {verifyArtifact, verifyManifest, type VerifiedNappletArtifact} from '../napplets/verified-artifact.ts';
import {verifiedLaunchMetadata} from '../napplets/verified-launch-metadata.ts';
import type {NappletDescriptor} from '../shell/workspace.ts';
import type {NeighborCatalog} from './catalog.ts';
import type {NeighborOwner} from './catalog-types.ts';
import type {ConnectedPeer} from './control.ts';

type UpdatePorts = {
  installed(owner: NeighborOwner): readonly NappletDescriptor[];
  retained(owner: NeighborOwner, pin: NappletDescriptor): Promise<VerifiedNappletArtifact|null>;
  icon(owner: NeighborOwner, artifact: VerifiedNappletArtifact, source:'published'|'neighborhood'): Promise<Uint8Array|undefined>;
  staged():void;
  file(catalog: NeighborCatalog, peer: ConnectedPeer, wire: string, hash: string): Promise<Uint8Array>;
  push(session: string, wire: string, event: string): Promise<boolean>;
  published(user:string, channelKey:string, event:NostrEvent):void;
};
function signedSlot(event: NostrEvent) {
  if (event.kind !== 35129) return undefined;
  const names = event.tags.filter(tag => tag[0] === 'd');
  if (names.length !== 1 || names[0]!.length !== 2 || !names[0]![1]) return undefined;
  return {kind:35129 as const, pubkey:event.pubkey, identifier:names[0]![1], relayHints:[]};
}
function sameSlot(pin: NappletDescriptor, publisher: string, appId: string) {
  return pin.source === 'published' && pin.publisher === publisher && pin.appId === appId;
}
function isInstalled(ports:UpdatePorts,owner:NeighborOwner,pin:NappletDescriptor) {
  owner.assertActive();
  return ports.installed(owner).some(item => sameSlot(item,pin.publisher,pin.appId) &&
    item.eventId === pin.eventId && item.version === pin.version);
}

async function discover(ports:UpdatePorts,catalog:NeighborCatalog, peer:ConnectedPeer, wire:string, event:NostrEvent) {
  const {owner,peerKey,session} = peer;
  const slot = signedSlot(event);
  if (!slot || peer.ephemeral) return;
  const pin = ports.installed(owner).find(item=>sameSlot(item,slot.pubkey,slot.identifier));
  if (!pin || !pin.eventId || pin.eventId === event.id) return;
  const route = await catalog.incomingRoute(owner,peerKey,session,wire);
  const allowed = async () => {
    if (!isInstalled(ports,owner,pin)) return false;
    const active = await catalog.incomingRoute(owner,peerKey,session,wire);
    return active.channelKey === route.channelKey && !active.muted.includes(event.pubkey) &&
      (await catalog.updates.choices(owner)).some(room=>room.channelKey===route.channelKey && room.get);
  };
  if (!await allowed()) return;
  const manifest = await verifyManifest(slot,event);
  if (manifest.format !== 'nip-5d') return;
  const installed = await ports.retained(owner,pin);
  if (!installed || installed.manifest.eventId !== pin.eventId || manifest.created_at <= installed.manifest.created_at) return;
  const known = await catalog.updates.list(owner,route.channelKey,'get');
  if (known.some(row=>row.pubkey===slot.pubkey && row.tags.some(tag=>tag[0]==='d' && tag[1]===slot.identifier) &&
    row.created_at >= manifest.created_at)) return;
  const validChoice = await catalog.updates.lease(owner,route.channelKey,'get');
  const exactPeer = {...peer, owner:{user:owner.user, assertActive() {
    validChoice(); owner.assertActive(); if (!isInstalled(ports,owner,pin)) throw Error('revoked');
  }}};
  if (!await allowed()) return;
  const artifact = await verifyArtifact(manifest,await ports.file(catalog,exactPeer,wire,manifest.expectedHtmlHash));
  const icon = verifiedLaunchMetadata(artifact).icon;
  if (!await allowed()) return;
  const picture = icon ? await ports.file(catalog,exactPeer,wire,icon.hash) : undefined;
  if (await allowed()) {
    exactPeer.owner.assertActive();
    await catalog.updates.save(exactPeer.owner,route.channelKey,'get',artifact,picture);
    ports.staged();
  }
}

export function createUpdateExchange(ports: UpdatePorts) {
  // Sent receipts are transient and scoped to the authenticated link. Reconnect offers the version again.
  const delivered = new Map<string, Set<string>>();
  const receiving = new Map<string,Promise<void>>();
  const sending = new Map<string,Promise<void>>();
  const changedWhileSending = new Set<string>();
  async function offer(catalog:NeighborCatalog, peer:ConnectedPeer) {
    if (peer.ephemeral) return;
    const {owner,session,peerKey} = peer;
    const done = delivered.get(session) ?? new Set<string>();
    delivered.set(session, done);
    for (const room of await catalog.updates.choices(owner)) {
      if (!room.share && !room.get) continue;
      const route = await catalog.incomingRoute(owner,peerKey,session,room.wireKey).catch(()=>null);
      if (!route || route.channelKey !== room.channelKey) continue;
      if (room.get) {
        const backlog=await catalog.content.query(owner,{channelKey:room.channelKey},[{kinds:[35129],limit:32}]);
        // One authenticated link has two transfer slots. Finish each archived
        // manifest before requesting another version from this peer.
        await backlog.reduce((previous,event)=>previous.then(()=>receive(catalog,peer,room.wireKey,event)).catch(()=>{}),Promise.resolve());
      }
      if (!room.share) continue;
      const muted=new Set(route.muted);
      const sharing = await catalog.updates.lease(owner,room.channelKey,'share');
      for (const event of await catalog.updates.list(owner,room.channelKey,'share')) {
        const key = JSON.stringify([room.channelKey,event.id]);
        if (done.has(key) || muted.has(event.pubkey)) continue;
        sharing(); owner.assertActive();
        if (await ports.push(session,room.wireKey,JSON.stringify(event))) done.add(key);
      }
    }
  }
  function receive(catalog:NeighborCatalog,peer:ConnectedPeer,wire:string,event:NostrEvent) {
      if (event.kind !== 35129) return Promise.resolve();
      const key=JSON.stringify([peer.owner.user,peer.session,wire,event.id]);
      const busy=receiving.get(key);
      if (busy) return busy;
      if (receiving.size >= 4) return Promise.resolve();
      const task=discover(ports,catalog,peer,wire,event).finally(()=>receiving.delete(key));
      receiving.set(key,task);
      return task;
    }
  return {
    async installed(catalog: NeighborCatalog, owner: NeighborOwner, pin: NappletDescriptor, source:'published'|'neighborhood') {
      if (!isInstalled(ports,owner,pin)) return;
      const rooms=(await catalog.updates.choices(owner)).filter(room=>room.share);
      if (!rooms.length) return;
      const artifact=await ports.retained(owner,pin);
      if (!artifact || artifact.manifest.eventId!==pin.eventId || artifact.manifest.format!=='nip-5d') return;
      const icon=verifiedLaunchMetadata(artifact).icon;
      const picture=icon ? await ports.icon(owner,artifact,source) : undefined;
      if (icon && !picture) return;
      await Promise.all(rooms.map(async room=>{
        if (!isInstalled(ports,owner,pin)) return;
        const sharing=await catalog.updates.lease(owner,room.channelKey,'share');
        const scoped={user:owner.user,assertActive(){owner.assertActive();sharing();}};
        await catalog.updates.save(scoped,room.channelKey,'share',artifact,picture);
        const {id,pubkey,created_at,kind,tags,content,sig}=artifact.manifest;
        const event={id,pubkey,created_at,kind,tags:tags.map(tag=>[...tag]),content,sig};
        if (await catalog.content.putEvent(scoped,{channelKey:room.channelKey},event)) ports.published(owner.user,room.channelKey,event);
      }));
    },
    receive,
    offer(catalog:NeighborCatalog,peer:ConnectedPeer,changed=false) {
      const busy=sending.get(peer.session);
      if (busy) {
        if (changed) changedWhileSending.add(peer.session);
        return busy;
      }
      const task=(async()=>{
        do {
          changedWhileSending.delete(peer.session);
          await offer(catalog,peer);
        } while (changedWhileSending.has(peer.session));
      })().finally(()=>sending.delete(peer.session));
      sending.set(peer.session,task); return task;
    },
    close(session:string) { delivered.delete(session); changedWhileSending.delete(session); },
  };
}
