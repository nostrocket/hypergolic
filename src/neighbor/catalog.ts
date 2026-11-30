import {createUpdateCatalog,updateChoice} from './update-catalog.ts';
import {createCatalogContent, type HashBytes} from './catalog-content.ts';
import type {CatalogStorage} from './catalog-storage.ts';
import {CatalogView, carried, carriers, opaque, projectChange, type HashText} from './catalog-view.ts';
import {defaultOffer, hexKey, NEARBY, parseOffer, reject, validName, type CatalogChange, type CatalogState,
  type LinkClass, type NeighborEvent, type NeighborInvitation, type NeighborOffer, type NeighborOwner,
  type NeighborScope, type NeighborSession, type RoomRecord, type Ticket} from './catalog-types.ts';

interface Listener {
  scope:NeighborScope; handler:(event:NeighborEvent)=>void; tail:Promise<void>;
}
type LinkOptions = {session:string; ephemeral?:boolean; nearby?:boolean};
type PendingMutation<T> = {value:T; namespace:string; changes:CatalogChange[]; links:Map<string,NeighborSession>};
type Edit<T> = (state:CatalogState, changes:CatalogChange[], links:Map<string,NeighborSession>)=>Promise<T>;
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
function validateTicket(ticket:NeighborInvitation & {token:string}):void {
  if (!ticket || typeof ticket !== 'object' || typeof ticket.autoAccept !== 'boolean') reject('invalid');
  hexKey(ticket.token); hexKey(ticket.wireKey); validName(ticket.name);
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
export function createNeighborCatalog(storage:CatalogStorage, hash:HashText, random:()=>string, services:readonly string[]=[], hashBytes:HashBytes=async()=>reject('unsupported'),readUpdateBody?:Parameters<typeof createUpdateCatalog>[2]) {
  const live=new Map<string,Map<string,NeighborSession>>();
  const observers=new Set<Listener>();
  let pending=0, closed=false, tail=Promise.resolve();
  // Directory writes and their corresponding transport-state changes become visible in the same order.
  function serial<T>(owner:NeighborOwner, action:()=>Promise<T>):Promise<T> {
    owner.assertActive();
    if (closed || pending>=128) return Promise.reject(Error('Neighbor catalog unavailable'));
    pending++;
    const result=tail.then(()=>{owner.assertActive(); return action();});
    tail=result.then(()=>{},()=>{});
    return result.finally(()=>{pending--;});
  }
  async function read<T>(owner:NeighborOwner, action:(state:CatalogState,links:ReadonlyMap<string,NeighborSession>)=>Promise<T>) {
    return serial(owner,()=>storage.access(owner,false,s=>action(s,live.get(owner.user)??new Map())));
  }
  function view(scope:NeighborScope,state:CatalogState, links:ReadonlyMap<string,NeighborSession>) {
    return new CatalogView(state,scope,links,hash);
  }
  function notify(user:string,namespace:string,changes:CatalogChange[]) {
    for(const event of changes)if(event.type==='neighborhood' && event.change==='removed')revokeUpdates(user,event.channelKey);
    for (const observer of observers) {
      if (observer.scope.user!==user) continue;
      observer.tail=observer.tail.then(async()=>{
        const events=await Promise.all(changes.map(change=>projectChange(hash,observer.scope,namespace,change)));
        for (const event of events) {
          if (!observers.has(observer)) return;
          observer.scope.assertActive(); observer.handler(event);
        }
      }).catch(()=>{observers.delete(observer);});
    }
  }
  function edit<T>(owner:NeighborOwner, action:Edit<T>) {
    return serial(owner,async()=>{
      const result:PendingMutation<T>=await storage.access(owner,true,async state=>{
        const links=new Map(live.get(owner.user)), changes:CatalogChange[]=[];
        const value=await action(state,changes,links);
        return {value,changes,namespace:state.namespace,links};
      });
      if(result.links.size) live.set(owner.user,result.links); else live.delete(owner.user);
      notify(owner.user,result.namespace,result.changes);
      return result.value;
    });
  }
  const namedKey=(name:string)=>hash(JSON.stringify(['hypergolic-neighbor-auto-v1',name]));
  async function verifyTicket(ticket:NeighborInvitation & {token:string}) {
    validateTicket(ticket);
    if (ticket.autoAccept && (ticket.name===NEARBY || ticket.wireKey!==await namedKey(ticket.name))) reject('invalid');
  }
  const content=createCatalogContent((owner,operation)=>serial(owner,()=>storage.access(owner,false,
    (state,io)=>operation(state,live.get(owner.user)??new Map(),io))),hashBytes);
  const {revoke:revokeUpdates,...updates}=createUpdateCatalog((owner,change,run)=>serial(owner,()=>storage.access(owner,change,run)),hashBytes,readUpdateBody);
  return {
    content,updates,
    // Teardown is tied to the old native session, even when its account lease has already expired.
    retireLink:(user:string,peerKey:string,session:string)=>{
      hexKey(user);identityKey(peerKey);opaque(session);
      const owner={user,assertActive(){}};
      return serial(owner,async()=>{
        const links=live.get(user), old=links?.get(peerKey);
        if(!links || !old || old.session!==session)return;
        links.delete(peerKey);if(!links.size)live.delete(user);
        const {namespace,events}=await storage.access(owner,false,async s=>{
          const events:CatalogChange[]=[];
          if(old.nearby && s.nearbyEnabled){changePeer(events,s.nearby,peerKey,'removed');changeRoom(events,s.nearby,'changed');}
          for(const room of s.rooms.filter(r=>r.carriers.includes(peerKey))){
            changePeer(events,room,peerKey,'unreachable');changeRoom(events,room,'changed');
          }
          return {namespace:s.namespace,events};
        });
        notify(user,namespace,events);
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
    list:(scope:NeighborScope)=>read(scope,async(s,l)=>Promise.all(carried(s).map(room=>view(scope,s,l).describe(room)))),
    peers:(scope:NeighborScope,id:string)=>read(scope,async(s,l)=>{
      const v=view(scope,s,l), room=await v.room(id);
      return Promise.all(carriers(room,l).map(key=>v.peer(room,key)));
    }),
    resolve:(scope:NeighborScope,address:string)=>read(scope,(s,l)=>view(scope,s,l).resolve(address)),
    destinationLabel:(scope:NeighborScope,address:string)=>read(scope,async(s,l)=>{
      const route=await view(scope,s,l).resolve(address),room=existing(carried(s).find(r=>r.channelKey===route.channelKey));
      if(!route.peerKey)return room.name;
      const peer=s.peers.find(p=>p.peerKey===route.peerKey);
      return (peer?.nickname??peer?.name??l.get(route.peerKey)?.name??'Nearby phone')+' · '+room.name;
    }),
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
      if(s.nearbyEnabled===enabled)return;
      s.nearbyEnabled=enabled;changeRoom(events,s.nearby,enabled?'added':'removed');
      if(!enabled) s.nearby={...s.nearby,channelKey:random(),muted:[],shareUpdates:false,getUpdates:false};
    }),
    setOffer:(scope:NeighborScope,id:string,offer:NeighborOffer)=>edit(scope,async(s,events,l)=>{
      const room=await view(scope,s,l).room(id); if(room.wireKey===NEARBY)reject('unsupported');
      room.offer=parseOffer(offer,services);changeRoom(events,room,'changed');return room.offer;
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
    setLink:(owner:NeighborOwner,peerKey:string,link:LinkClass|null,name:string|undefined,options:LinkOptions)=>edit(owner,async(s,events,links)=>{
      identityKey(peerKey);opaque(options.session);
      const before=links.get(peerKey);
      if(link===null) {
        if(!before || before.session!==options.session)return;
        links.delete(peerKey);
      } else {
        if(!['proximity','local','internet'].includes(link))reject('invalid');
        const ephemeral=options.ephemeral??false,nearby=options.nearby??link==='proximity';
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
    management:(owner:NeighborOwner)=>read(owner,async(s,links)=>({
      nearbyEnabled:s.nearbyEnabled,nearbyChoice:updateChoice(s.nearby),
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
    inviteManaged:(owner:NeighborOwner,channelKey:string,peerKey:string)=>edit(owner,async(s)=>{
      const room=existing(s.rooms.find(r=>r.channelKey===channelKey));
      existing(s.peers.find(p=>p.peerKey===peerKey));
      if(room.carriers.includes(peerKey) || s.outgoing.some(t=>t.wireKey===room.wireKey && t.peerKey===peerKey))return;
      if(s.outgoing.length>=maxTickets)reject('denied');
      s.outgoing.push({peerKey,wireKey:room.wireKey,name:room.name,autoAccept:room.autoAccept,token:random()});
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
      return {channelKey:room.channelKey,wireKey:room.wireKey,offer:room.offer,remoteOffer,muted:room.muted};
    }),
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
    markIdentityErasure:storage.markErasure,
    reconcileIdentityErasures:async(vault:string,accounts:readonly string[],nativePending:string|null,eraseKey:(account:string)=>Promise<void>)=>{
      const present=new Set(accounts.map(hexKey));
      if(!present.size)reject('invalid');
      const pending=await storage.pendingErasures(vault);
      await Promise.all(pending.map(async({user})=>{
        if(nativePending===user)return;
        if(!present.has(user)){
          const owner={user,assertActive(){}};
          await serial(owner,async()=>{
            // Native key erasure and local data cleanup are idempotent. Retain the marker until both succeed.
            await eraseKey(user);await storage.erase(owner);live.delete(user);revokeUpdates(user);
            for(const observer of observers)if(observer.scope.user===user)observers.delete(observer);
          });
        }
        await storage.finishErasure(vault,user);
      }));
    },
    clearAccount:(owner:NeighborOwner)=>serial(owner,async()=>{
      await storage.erase(owner);live.delete(owner.user);revokeUpdates(owner.user);
      for(const listener of observers)if(listener.scope.user===owner.user)observers.delete(listener);
    }),
    close:async()=>{closed=true;revokeUpdates();await tail;revokeUpdates();observers.clear();live.clear();await storage.close();},
  };
}
export type NeighborCatalog = ReturnType<typeof createNeighborCatalog>;
