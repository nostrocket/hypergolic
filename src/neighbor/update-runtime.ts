import type {NostrEvent} from 'nostr-tools/pure';
import {openPublishedArtifactCache} from '../napplets/published-artifact-cache.ts';
import type {PublishedSessionDependencies} from '../napplets/published-session.ts';
import {verifyManifest, verifyArtifact, type VerifiedNappletArtifact} from '../napplets/verified-artifact.ts';
import type {LaunchReviewMedia} from '../napplets/launch-review-media.ts';
import {verifiedLaunchMetadata} from '../napplets/verified-launch-metadata.ts';
import type {IdentityTransition} from '../security/identity-transition.ts';
import type {NappletDescriptor} from '../shell/workspace.ts';
import type {SQLiteModule} from '../storage/ports.ts';
import type {NeighborCatalog} from './catalog.ts';
import {getNeighborCatalog} from './catalog-native.ts';
import type {NeighborOwner} from './catalog-types.ts';
import type {ConnectedPeer} from './control.ts';
import {neighborLink} from './native.ts';
import {fetchUpdateFile} from './peer-content.ts';
import {createUpdateExchange} from './update-exchange.ts';

const peers = new Map<string, ConnectedPeer>();
let exchange: ReturnType<typeof createUpdateExchange>|undefined;
const listeners = new Set<()=>void>();
const publications=new Set<(user:string,channelKey:string,event:NostrEvent)=>void>();
export function observePublishedUpdates(listener:(user:string,channelKey:string,event:NostrEvent)=>void) {
  publications.add(listener); return ()=>{publications.delete(listener);};
}
export function observeUpdateAvailability(listener:()=>void) {
  listeners.add(listener); return () => {listeners.delete(listener);};
}
export function notifyUpdateAvailability() { for (const listener of listeners) listener(); }
export function offerNeighborUpdates(catalog:NeighborCatalog, peer:ConnectedPeer,changed=false) {
  peers.set(peer.session,peer);
  void exchange?.offer(catalog,peer,changed).catch(()=>{});
}
export function retireUpdatePeer(session:string) {peers.delete(session);exchange?.close(session);}
export function incomingNeighborUpdate(catalog:NeighborCatalog, peer:ConnectedPeer, wire:string, event:NostrEvent) {
  if (event.kind !== 35129) return;
  void exchange?.receive(catalog,peer,wire,event).catch(()=>{});
}

export function bindNeighborUpdates(identity:IdentityTransition, sqlite:SQLiteModule,
  media: Pick<LaunchReviewMedia,'cachedIcon'|'readIcon'>): NonNullable<PublishedSessionDependencies['neighborUpdates']> {
  function selected(owner:NeighborOwner) {
    owner.assertActive();
    const account=identity.sessionAuthority();
    if (account.user!==owner.user) throw Error('revoked');
    account.assertActive(); return account;
  }
  function installed(owner:NeighborOwner) {
    selected(owner);
    const workspace=identity.getSnapshot().session.workspace.getSnapshot().workspace;
    return [...workspace.sessions,...workspace.pins??[]].filter(row=>row.source==='published' && !!row.eventId);
  }
  async function retained(owner:NeighborOwner,pin:NappletDescriptor) {
    const account=selected(owner);
    if (!pin.eventId) return null;
    const store=await openPublishedArtifactCache(sqlite,{owner:{user:owner.user,publisher:pin.publisher,appId:pin.appId,
      assertActive(){owner.assertActive();account.assertActive();}},epoch:account.epoch,currentEpoch:()=>identity.sessionAuthority().epoch});
    try { return await store.get(pin.appId,pin.eventId); }
    finally {await store.close();}
  }
  exchange=createUpdateExchange({installed,retained,file:fetchUpdateFile,push:neighborLink.update,
    published(user,channelKey,event) {for (const fn of publications) fn(user,channelKey,event);},
    staged:notifyUpdateAvailability,
    async icon(owner,artifact,source) {
      const icon=verifiedLaunchMetadata(artifact).icon;
      if (!icon) return undefined;
      const hit=media.cachedIcon?.(icon);
      if (hit) return hit;
      const catalog=await getNeighborCatalog();
      for (const room of await catalog.updates.choices(owner)) {
        if (!room.get) continue;
        const files=await catalog.updates.list(owner,room.channelKey,'get');
        if (!files.some(row=>row.id===artifact.manifest.id)) continue;
        const body=await catalog.updates.file(owner,room.channelKey,icon.hash,'get');
        if (body) return body;
      }
      if (source==='published') {
        owner.assertActive();
        await media.readIcon(icon,new AbortController().signal);
        owner.assertActive();
        return media.cachedIcon?.(icon);
      }
      return undefined;
    }});
  const bound=exchange;
  async function find(catalog:NeighborCatalog,owner:NeighborOwner,pin:NappletDescriptor,previous:number) {
    const rooms=(await catalog.updates.choices(owner)).filter(room=>room.get);
    const carried=await Promise.all(rooms.map(async room=>({
      room, events:await catalog.updates.list(owner,room.channelKey,'get'),
    })));
    let best:{channel:string;name:string;event:NostrEvent}|undefined;
    for (const {room,events} of carried) for (const event of events) {
      if (event.pubkey!==pin.publisher || !event.tags.some(t=>t[0]==='d' && t[1]===pin.appId) ||
          event.created_at<=previous || event.id===pin.eventId) continue;
      if (!best || event.created_at>best.event.created_at ||
          event.created_at===best.event.created_at && event.id<best.event.id) {
        best={channel:room.channelKey,name:room.name,event};
      }
    }
    return best;
  }
  return {
    async available(owner,pin) {
      const catalog=await getNeighborCatalog();
      if (!(await catalog.updates.choices(owner)).some(room=>room.get)) return undefined;
      const current=await retained(owner,pin);
      if (!current || current.manifest.eventId!==pin.eventId) return undefined;
      return (await find(catalog,owner,pin,current.manifest.created_at))?.name;
    },
    async installed(owner,pin,source) {
      const catalog=await getNeighborCatalog();
      await bound.installed(catalog,owner,pin,source);
      for (const peer of peers.values()) if (peer.owner.user===owner.user) offerNeighborUpdates(catalog,peer,true);
    },
    async candidate(owner,pin,previous) {
      const catalog=await getNeighborCatalog();
      const best=await find(catalog,owner,pin,previous);
      if (!best) return null;
      const [assertActive,manifest]=await Promise.all([
        catalog.updates.lease(owner,best.channel,'get'),
        verifyManifest({kind:35129,pubkey:pin.publisher,identifier:pin.appId,relayHints:[]},best.event),
      ]);
      const bytes=await catalog.updates.file(owner,best.channel,manifest.expectedHtmlHash,'get');
      if (!bytes) throw Error('Missing verified neighborhood update');
      const artifact:VerifiedNappletArtifact=await verifyArtifact(manifest,bytes);
      assertActive();
      return {artifact,neighborhood:best.name,assertActive};
    },
  };
}
