import {type createUpdateCatalog,updateChoice} from './update-catalog.ts';
import type {HashBytes} from './catalog-content.ts';
import {createCatalogContext,accountOperations,type CatalogContext} from './catalog-context.ts';
import type {CatalogStorage} from './catalog-storage.ts';
import {carried, carriers, opaque, type HashText} from './catalog-view.ts';
import {defaultOffer, hexKey, NEARBY, parseOffer, reject, validName, type CatalogChange, type CatalogState,
  type LinkClass, type NeighborEvent, type NeighborInvitation, type NeighborOffer, type NeighborOwner,
  type NeighborScope, type NeighborSession, type RoomRecord, type Route} from './catalog-types.ts';

type LinkOptions = {session:string; ephemeral?:boolean; nearby?:boolean};
function identityKey(value:unknown):string {
  if (typeof value !== 'string' || !/^[A-Za-z0-9._:-]{1,256}$/.test(value)) reject('invalid');
  return value;
}
const maxRooms=64, maxPeers=128, maxTickets=128;
function existing<T>(item:T|undefined):T {return item ?? reject('not found');}
function changeRoom(changes:CatalogChange[], room:RoomRecord, change:'added'|'removed'|'changed') {
  changes.push({type:'neighborhood',channelKey:room.channelKey,change});
}
function changePeer(changes:CatalogChange[], room:RoomRecord, peerKey:string, change:'added'|'removed'|'reachable'|'unreachable'|'changed') {
  changes.push({type:'peer',channelKey:room.channelKey,peerKey,change});
}
function leaveRoom(state:CatalogState, room:RoomRecord, random:()=>string, changes:CatalogChange[]) {
  if (room.wireKey===NEARBY) {
    state.nearbyEnabled=false;state.nearby={...room,channelKey:random(),muted:[],shareUpdates:false,getUpdates:false};
  } else {
    state.rooms=state.rooms.filter(r=>r.channelKey!==room.channelKey);trimTickets(state,room.wireKey);
    for (const peer of state.peers) delete peer.offers[room.wireKey];
  }
  changeRoom(changes,room,'removed');
}
function trimTickets(state:CatalogState, wireKey:string) {
  state.outgoing=state.outgoing.filter(t=>t.wireKey!==wireKey);
  state.incoming=state.incoming.filter(t=>t.wireKey!==wireKey);
  state.replies=state.replies.filter(t=>t.wireKey!==wireKey);
}
function addCarrier(room:RoomRecord,key:string,changes:CatalogChange[]) {
  if (!room.carriers.includes(key)) {
    if (room.carriers.length>=maxPeers) reject('denied');
    room.carriers.push(key); changePeer(changes,room,key,'added'); changeRoom(changes,room,'changed');
  }
}
function admitRoom(state:CatalogState, invitation:NeighborInvitation, random:()=>string, changes:CatalogChange[]):RoomRecord {
  const found=state.rooms.find(r=>r.wireKey===invitation.wireKey);
  if (found) {
    if (found.name!==invitation.name || found.autoAccept!==invitation.autoAccept) reject('invalid');
    return found;
  }
  if (state.rooms.length>=maxRooms) reject('denied');
  const room={...invitation,channelKey:random(),offer:defaultOffer(),carriers:[],muted:[]};
  state.rooms.push(room); changeRoom(changes,room,'added'); return room;
}
function carriesPeer(room:RoomRecord,links:ReadonlyMap<string,NeighborSession>,key:string) {
  return room.wireKey===NEARBY ? links.get(key)?.nearby===true : room.carriers.includes(key);
}
function pairedPeer(state:CatalogState,links:ReadonlyMap<string,NeighborSession>,peerKey:string,session:string) {
  const path=links.get(identityKey(peerKey));
  if (!path || path.session!==session || path.ephemeral || !state.peers.some(row=>row.peerKey===peerKey)) reject('denied');
}
function linkOperations({storage, read, notify, live, serial, retireWatchedRoutes}: CatalogContext) {
  return {
    // Teardown is tied to the old native session, even when its account lease has already expired.
    retireLink:(user:string,peerKey:string,session:string)=>{
      hexKey(user);identityKey(peerKey);opaque(session);
      const owner={user,assertActive(){}};
      return serial(owner,async()=>{
        const links=live.get(user), old=links?.get(peerKey);
        if(!links || !old || old.session!==session)return;
        links.delete(peerKey);if(!links.size)live.delete(user);
        const {state,events}=await storage.access(owner,false,async s=>{
          const events:CatalogChange[]=[];
          if(old.nearby && s.proximityAvailable && s.nearbyEnabled){changePeer(events,s.nearby,peerKey,'removed');changeRoom(events,s.nearby,'changed');}
          for(const room of s.rooms.filter(r=>r.carriers.includes(peerKey))){
            changePeer(events,room,peerKey,'unreachable');changeRoom(events,room,'changed');
          }
          return {state:s,events};
        });
        retireWatchedRoutes(user,state,links);
        notify(user,state.namespace,events);
      });
    },
    forwardPeers:(owner:NeighborOwner,peerKey:string,session:string,wireKey:string,direct:boolean)=>read(owner,async(s,l)=>{
      const source=l.get(peerKey), room=existing(carried(s).find(r=>r.wireKey===wireKey));
      if(typeof direct!=='boolean')reject('invalid');
      const keys=carriers(room,l);
      if(!source || source.session!==session || !keys.includes(peerKey) || (source.ephemeral && room.wireKey!==NEARBY)) reject('denied');
      if(direct)return [];
      return keys.flatMap(key=>{
        if(key===peerKey)return [];
        const path=l.get(key),offer=s.peers.find(p=>p.peerKey===key)?.offers[wireKey];
        return path && (wireKey===NEARBY || offer?.relayWrite)?[{peerKey:key,session:path.session}]:[];
      });
    }),
  };
}

function guestQueries({read, view, observers, watchRouteRemoval}: CatalogContext) {
  type Peer = Pick<Route['peers'][number],'peerKey'|'session'>;
  async function watchDestination(scope:NeighborScope,address:string,retired:()=>void,
    permission?:'relayWrite'|'blobWrite', selected?:Peer) {
    let stop: (()=>void)|undefined;
    try {
      return await read(scope,async(s,l)=>{
        const route=await view(scope,s,l).resolve(address);
        const peers=permission ? route.peers.filter(peer=>(peer.offer?.[permission] ?? route.wireKey===NEARBY) &&
          (!selected || peer.peerKey===selected.peerKey && peer.session===selected.session)) : [];
        if (selected && peers.length!==1) reject('not found');
        const room=existing(carried(s).find(r=>r.channelKey===route.channelKey));
        const peer=s.peers.find(row=>row.peerKey===route.peerKey);
        const label=route.peerKey ? (peer?.nickname??peer?.name??l.get(route.peerKey)?.name??'Nearby phone')+' · '+room.name : room.name;
        stop=watchRouteRemoval(scope,route,retired,permission?{permission,peers}:undefined);
        return {route,label,stop};
      });
    } catch(error) {
      stop?.();
      throw error;
    }
  }
  return {
    list:(scope:NeighborScope)=>read(scope,async(s,l)=>Promise.all(carried(s).map(room=>view(scope,s,l).describe(room)))),
    peers:(scope:NeighborScope,id:string)=>read(scope,async(s,l)=>{
      const v=view(scope,s,l), room=await v.room(id);
      return Promise.all(carriers(room,l).map(key=>v.peer(room,key)));
    }),
    resolve:(scope:NeighborScope,address:unknown)=>read(scope,(s,l)=>view(scope,s,l).resolve(address)),
    async reviewUploadDestination(scope:NeighborScope,address:string,retired:()=>void) {
      const {label,stop}=await watchDestination(scope,address,retired);
      return {label,stop};
    },
    async watchUploadPeer(scope:NeighborScope,address:string,peer:Peer,retired:()=>void) {
      const {stop}=await watchDestination(scope,address,retired,'blobWrite',peer);
      return stop;
    },
    async resolveForPublication(scope:NeighborScope,address:string,retired:()=>void) {
      const {route,stop}=await watchDestination(scope,address,retired,'relayWrite');
      return {route,stop};
    },
    inviteChoices:(scope:NeighborScope,id:string,candidateIds?:string[])=>read(scope,async(s,l)=>{
      const v=view(scope,s,l), room=await v.room(id);
      if(room.wireKey===NEARBY) reject('unsupported');
      const selected=await v.candidates(room,candidateIds);
      const durable=new Set(s.peers.map(peer=>peer.peerKey)), current=new Set(room.carriers);
      return selected.flatMap(({key,display})=>durable.has(key) && !current.has(key)?[display]:[]);
    }),
    preview:(scope:NeighborScope,id:string,candidates:string[]=[])=>read(scope,async(s,l)=>{
      const v=view(scope,s,l), room=await v.room(id);
      return {neighborhood:await v.describe(room),candidates:(await v.candidates(room,candidates)).map(c=>c.display)};
    }),
    onChange(scope:NeighborScope,handler:(event:NeighborEvent)=>void) {
      scope.assertActive();
      const observer={scope,handler,tail:Promise.resolve()}; observers.add(observer);
      return ()=>{observers.delete(observer);};
    },
  };
}

function guestChanges({random, services, edit, view, namedKey}: CatalogContext) {
  return {
    create:(scope:NeighborScope,request:{name:string;autoAccept?:boolean})=>edit(scope,async(s,events,l)=>{
      if (!request || typeof request!=='object' || (request.autoAccept!==undefined && typeof request.autoAccept!=='boolean')) reject('invalid');
      const name=validName(request.name),autoAccept=request.autoAccept??false;
      if (name===NEARBY && autoAccept) reject('unsupported');
      const wireKey=autoAccept?await namedKey(name):random();
      const room=admitRoom(s,{wireKey,name,autoAccept},random,events);
      return view(scope,s,l).describe(room);
    }),
    leave:(scope:NeighborScope,id:string)=>edit(scope,async(s,events,l)=>{
      const room=await view(scope,s,l).room(id);
      leaveRoom(s,room,random,events);
    }),
    setNearbyEnabled:(owner:NeighborOwner,enabled:boolean)=>edit(owner,async(s,events)=>{
      if(typeof enabled!=='boolean') reject('invalid');
      if(!s.proximityAvailable)reject('unsupported');
      if(s.nearbyEnabled===enabled)return;
      s.nearbyEnabled=enabled;changeRoom(events,s.nearby,enabled?'added':'removed');
      if(!enabled) s.nearby={...s.nearby,channelKey:random(),muted:[],shareUpdates:false,getUpdates:false};
    }),
    setOffer:(scope:NeighborScope,id:string,offer:NeighborOffer)=>edit(scope,async(s,events,l)=>{
      const room=await view(scope,s,l).room(id); if(room.wireKey===NEARBY)reject('unsupported');
      const next=parseOffer(offer,services);
      if(room.offer.relayOwn && !next.relayOwn)room.relayOwnRevision=random();
      if(room.offer.blobOwn && !next.blobOwn)room.blobOwnRevision=random();
      room.offer=next;changeRoom(events,room,'changed');return room.offer;
    }),
    mute:(scope:NeighborScope,id:string,author:string,muted:boolean)=>edit(scope,async(s,events,l)=>{
      const room=await view(scope,s,l).room(id);
      hexKey(author);if(typeof muted!=='boolean')reject('invalid');
      if(muted===room.muted.includes(author))return;
      if(muted && room.muted.length>=512)reject('denied');
      room.muted=muted?[...room.muted,author]:room.muted.filter(k=>k!==author);changeRoom(events,room,'changed');
    }),
    invite:(scope:NeighborScope,id:string,candidates:string[])=>edit(scope,async(s,_events,l)=>{
      const v=view(scope,s,l),room=await v.room(id); if(room.wireKey===NEARBY)reject('unsupported');
      const selected=await v.candidates(room,candidates);
      const durable=new Set(s.peers.map(p=>p.peerKey)),current=new Set(room.carriers);
      if(selected.some(candidate=>!durable.has(candidate.key)))reject('denied');
      let count=0;
      for(const {key} of selected) {
        if(current.has(key)) continue;
        if(!s.outgoing.some(t=>t.wireKey===room.wireKey && t.peerKey===key)) {
          if(s.outgoing.length>=maxTickets)reject('denied');
          s.outgoing.push({peerKey:key,wireKey:room.wireKey,name:room.name,autoAccept:room.autoAccept,token:random()});
        }
        count++;
      }
      return {status:'sent' as const,count};
    }),
  };
}

function peerPresence({edit}: CatalogContext) {
  return {
    setLink:(owner:NeighborOwner,peerKey:string,link:LinkClass|null,name:string|undefined,options:LinkOptions)=>edit(owner,async(s,events,links)=>{
      identityKey(peerKey);opaque(options.session);
      const before=links.get(peerKey);
      if(link===null) {
        if(!before || before.session!==options.session)return;
        links.delete(peerKey);
      } else {
        if(!['proximity','local','internet'].includes(link))reject('invalid');
        if(link==='proximity' && !s.proximityAvailable)reject('unsupported');
        const ephemeral=options.ephemeral??false,nearby=s.proximityAvailable && (options.nearby??link==='proximity');
        if(name!==undefined)validName(name);
        if(ephemeral && s.peers.some(p=>p.peerKey===peerKey))reject('denied');
        if(!ephemeral) {
          const saved=s.peers.find(p=>p.peerKey===peerKey);
          if(saved) {if(name!==undefined)saved.name=name;}
          else {if(s.peers.length>=maxPeers)reject('denied');s.peers.push({peerKey,name,offers:{}});}
        }
        links.set(peerKey,{session:options.session,link,name,nearby,ephemeral});
      }
      const now=links.get(peerKey);
      if(s.nearbyEnabled && (before?.nearby||now?.nearby)) {
        changePeer(events,s.nearby,peerKey,!before?.nearby?'added':!now?.nearby?'removed':'changed');
        changeRoom(events,s.nearby,'changed');
      }
      for(const room of s.rooms.filter(r=>r.carriers.includes(peerKey))){
        changePeer(events,room,peerKey,!now?'unreachable':before?'changed':'reachable');changeRoom(events,room,'changed');
      }
    }),
  };
}

function managementOperations({random, read, edit, namedKey, serial, storage}: CatalogContext) {
  return {
    // Events and file bytes held on this phone, by neighborhood. Read-only; used for leave confirmations.
    storageUsage:(owner:NeighborOwner)=>serial(owner,()=>storage.access(owner,false,async(s,io)=>{
      const rows=await io.all<{channel:string;kind:string;count:number;bytes:number}>(
        'SELECT channel, kind, COUNT(*) AS count, COALESCE(SUM(size),0) AS bytes FROM neighbor_objects WHERE user=? GROUP BY channel, kind',owner.user);
      const usage:Record<string,{events:number;fileBytes:number}>={};
      for(const {channelKey} of [s.nearby,...s.rooms]) usage[channelKey]={events:0,fileBytes:0};
      for(const row of rows) {
        const entry=usage[row.channel];
        if(!entry)continue;
        if(row.kind==='event')entry.events+=row.count; else entry.fileBytes+=row.bytes;
      }
      return usage;
    })),
    management:(owner:NeighborOwner)=>read(owner,async(s,links)=>({
      proximityAvailable:s.proximityAvailable,nearbyEnabled:s.nearbyEnabled,nearbyChoice:updateChoice(s.nearby),
      peers:s.peers.map(peer=>({
        peerKey:peer.peerKey,name:peer.nickname??peer.name??'Nearby phone',nickname:peer.nickname??'',
        session:links.get(peer.peerKey)?.session,link:links.get(peer.peerKey)?.link,
      })),
      encounters:[...links.values()].flatMap(link=>link.ephemeral?[{session:link.session,name:link.name??'Nearby phone'}]:[]),
      rooms:s.rooms.map(room=>({...updateChoice(room),autoAccept:room.autoAccept,
        carriers:[...room.carriers],reachable:room.carriers.filter(k=>links.has(k)).length,
        invited:s.outgoing.flatMap(ticket=>ticket.wireKey===room.wireKey?[ticket.peerKey]:[])})),
      invitations:s.incoming.map(ticket=>({token:ticket.token,peerKey:ticket.peerKey,name:ticket.name,
        peerName:s.peers.find(p=>p.peerKey===ticket.peerKey)?.nickname??s.peers.find(p=>p.peerKey===ticket.peerKey)?.name??'Nearby phone'})),
    })),
    createManaged:(owner:NeighborOwner,name:string,autoAccept:boolean)=>edit(owner,async(s,events)=>{
      validName(name);if(typeof autoAccept!=='boolean')reject('invalid');
      if(name===NEARBY && autoAccept)reject('unsupported');
      admitRoom(s,{name,autoAccept,wireKey:autoAccept?await namedKey(name):random()},random,events);
    }),
    leaveManaged:(owner:NeighborOwner,channelKey:string)=>edit(owner,async(s,events)=>{
      leaveRoom(s,existing(s.rooms.find(r=>r.channelKey===channelKey)),random,events);
    }),
    inviteManaged:(owner:NeighborOwner,channelKey:string,peerKey:string,session?:string,ticketToken?:string)=>edit(owner,async(s,_,links)=>{
      if(session!==undefined) pairedPeer(s,links,peerKey,session);
      const room=existing(s.rooms.find(r=>r.channelKey===channelKey));
      existing(s.peers.find(p=>p.peerKey===peerKey));
      if(room.carriers.includes(peerKey)) {
        if(session!==undefined)reject('denied');
        return;
      }
      if(s.outgoing.some(t=>t.wireKey===room.wireKey && t.peerKey===peerKey))return;
      const token = ticketToken === undefined ? random() : hexKey(ticketToken);
      if(s.outgoing.length>=maxTickets || s.outgoing.some(t=>t.peerKey===peerKey && t.token===token))reject('denied');
      s.outgoing.push({peerKey,wireKey:room.wireKey,name:room.name,autoAccept:room.autoAccept,token});
    }),
    listConnections:(owner:NeighborOwner)=>read(owner,async (s,links)=>s.peers.map(peer=>({
      peerKey:peer.peerKey, name:peer.nickname??peer.name, reachable:links.has(peer.peerKey),
      neighborhoods:s.rooms.flatMap(room=>room.carriers.includes(peer.peerKey)?[room.name]:[]),
    }))),
    renamePeer:(owner:NeighborOwner,peerKey:string,name:string|null)=>edit(owner,async(s,events,l)=>{
      const peer=existing(s.peers.find(p=>p.peerKey===peerKey));
      if(name===null) delete peer.nickname; else peer.nickname=validName(name);
      for(const room of carried(s)) if(carriesPeer(room,l,peerKey)) changePeer(events,room,peerKey,'changed');
    }),
    forgetPeer:(owner:NeighborOwner,peerKey:string)=>edit(owner,async(s,events,l)=>{
      existing(s.peers.find(p=>p.peerKey===peerKey));
      for(const room of carried(s)) {
        if(!carriesPeer(room,l,peerKey))continue;
        room.carriers=room.carriers.filter(k=>k!==peerKey);
        changePeer(events,room,peerKey,'removed'); changeRoom(events,room,'changed');
      }
      l.delete(peerKey);
      s.peers=s.peers.filter(p=>p.peerKey!==peerKey);
      s.outgoing=s.outgoing.filter(t=>t.peerKey!==peerKey);
      s.incoming=s.incoming.filter(t=>t.peerKey!==peerKey);
      s.replies=s.replies.filter(t=>t.peerKey!==peerKey);
    }),
  };
}

function channelAnnouncements({read, edit}: CatalogContext) {
  return {
    // Advertise only auto-accepted channels or those explicitly shared with this peer.
    channelsForPeer:(owner:NeighborOwner,peerKey:string,session:string)=>read(owner,async(s,l)=>{
      pairedPeer(s,l,peerKey,session);
      return s.rooms.flatMap(r=>r.autoAccept || r.carriers.includes(peerKey)?[{wireKey:r.wireKey,offer:r.offer}]:[]);
    }),
    // The authenticated remote replaces its complete advertised channel list atomically.
    // An unknown unlisted channel cannot gain a carrier through an announcement.
    receiveChannels:(owner:NeighborOwner,peerKey:string,session:string,announcements:{wireKey:string;offer:NeighborOffer}[])=>edit(owner,async(s,events,l)=>{
      pairedPeer(s,l,peerKey,session);
      if(!Array.isArray(announcements) || announcements.length>maxRooms)reject('invalid');
      const remote=new Map<string,NeighborOffer>();
      for(const entry of announcements) {
        if(!entry || typeof entry!=='object')reject('invalid');
        const key=hexKey(entry.wireKey);
        if(remote.has(key))reject('invalid');
        remote.set(key,parseOffer(entry.offer));
      }
      const peer=existing(s.peers.find(p=>p.peerKey===peerKey));
      for(const room of s.rooms) {
        const offer=remote.get(room.wireKey);
        if(!offer) {
          if(!room.carriers.includes(peerKey))continue;
          // Only an established advertisement can be withdrawn. An invitation acceptance
          // can be in flight when the peer's older snapshot reaches this connection.
          if(!peer.offers[room.wireKey])continue;
          delete peer.offers[room.wireKey];
          room.carriers=room.carriers.filter(k=>k!==peerKey);
          changePeer(events,room,peerKey,'removed');changeRoom(events,room,'changed');
        } else if(room.autoAccept || room.carriers.includes(peerKey)) {
          const existed=room.carriers.includes(peerKey);
          addCarrier(room,peerKey,events);
          const changed=JSON.stringify(peer.offers[room.wireKey])!==JSON.stringify(offer);
          peer.offers[room.wireKey]=offer;
          if(existed && changed)changePeer(events,room,peerKey,'changed');
        }
      }
    }),
    incomingRoute:(owner:NeighborOwner,peerKey:string,session:string,wireKey:string)=>read(owner,async(s,l)=>{
      const path=l.get(peerKey);
      if(!path || path.session!==session)reject('denied');
      const room=existing(carried(s).find(r=>r.wireKey===wireKey));
      if((path.ephemeral && room.wireKey!==NEARBY) || !carriers(room,l).includes(peerKey))reject('denied');
      const remoteOffer=wireKey===NEARBY ? s.nearby.offer : s.peers.find(p=>p.peerKey===peerKey)?.offers[wireKey];
      return {channelKey:room.channelKey,wireKey:room.wireKey,offer:room.offer,remoteOffer,muted:room.muted,
        relayOwnRevision:room.relayOwnRevision,blobOwnRevision:room.blobOwnRevision};
    }),
  };
}

function invitationOperations({random, read, edit, verifyTicket}: CatalogContext) {
  return {
    listInvites:(owner:NeighborOwner)=>read(owner,async s=>s.incoming),
    pendingForPeer:(owner:NeighborOwner,peerKey:string,session:string)=>read(owner,async(s,l)=>{
      pairedPeer(s,l,peerKey,session);
      return {invitations:s.outgoing.filter(t=>t.peerKey===peerKey),replies:s.replies.filter(t=>t.peerKey===peerKey)};
    }),
    receiveInvite:(owner:NeighborOwner,peerKey:string,session:string,invitation:NeighborInvitation & {token:string})=>edit(owner,async(s,_,links)=>{
      pairedPeer(s,links,peerKey,session);await verifyTicket(invitation);
      const prior=[...s.incoming,...s.replies].find(t=>t.token===invitation.token && t.peerKey===peerKey);
      if(prior){
        if(prior.wireKey!==invitation.wireKey || prior.name!==invitation.name || prior.autoAccept!==invitation.autoAccept)reject('invalid');
        return;
      }
      if(s.incoming.length>=maxTickets)reject('denied');
      s.incoming.push({token:invitation.token,wireKey:invitation.wireKey,name:invitation.name,autoAccept:invitation.autoAccept,peerKey});
    }),
    acceptInvite:(owner:NeighborOwner,peerKey:string,token:string)=>edit(owner,async(s,events)=>{
      const invitation=existing(s.incoming.find(t=>t.peerKey===peerKey && t.token===hexKey(token)));
      if(s.replies.length>=maxTickets)reject('denied');
      const {wireKey,name,autoAccept}=invitation;
      const room=admitRoom(s,{wireKey,name,autoAccept},random,events);
      addCarrier(room,peerKey,events);
      s.incoming=s.incoming.filter(t=>t!==invitation);
      s.replies.push({...invitation,accepted:true});
    }),
    declineInvite:(owner:NeighborOwner,peerKey:string,token:string)=>edit(owner,async s=>{
      const invitation=existing(s.incoming.find(t=>t.peerKey===peerKey && t.token===hexKey(token)));
      if(s.replies.length>=maxTickets)reject('denied');
      s.incoming=s.incoming.filter(t=>t!==invitation); s.replies.push({...invitation,accepted:false});
    }),
    receiveAcceptance:(owner:NeighborOwner,peerKey:string,session:string,token:string,accepted:boolean)=>edit(owner,async(s,events,l)=>{
      pairedPeer(s,l,peerKey,session);hexKey(token);if(typeof accepted!=='boolean')reject('invalid');
      const pending=s.outgoing.find(t=>t.peerKey===peerKey && t.token===token);
      if(!pending)return;
      if(accepted)addCarrier(existing(s.rooms.find(r=>r.wireKey===pending.wireKey)),peerKey,events);
      s.outgoing=s.outgoing.filter(t=>t!==pending);
    }),
    acknowledgeReply:(owner:NeighborOwner,peerKey:string,session:string,token:string)=>edit(owner,async(s,_,l)=>{
      pairedPeer(s,l,peerKey,session);hexKey(token);
      s.replies=s.replies.filter(t=>!(t.peerKey===peerKey && t.token===token));
    }),
  };
}

export function createNeighborCatalog(storage:CatalogStorage, hash:HashText, random:()=>string, services:readonly string[]=[], hashBytes:HashBytes=async()=>reject('unsupported'),readUpdateBody?:Parameters<typeof createUpdateCatalog>[2]) {
  const context = createCatalogContext(storage, hash, random, services, hashBytes, readUpdateBody);
  return {
    proximityAvailable: storage.proximityAvailable, content: context.content, updates: context.updates, close: context.close,
    ...linkOperations(context),
    ...guestQueries(context),
    ...guestChanges(context),
    ...peerPresence(context),
    ...managementOperations(context),
    ...channelAnnouncements(context),
    ...invitationOperations(context),
    ...accountOperations(context),
  };
}
export type NeighborCatalog = ReturnType<typeof createNeighborCatalog>;
