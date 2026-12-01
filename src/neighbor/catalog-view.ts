import {NEARBY, defaultOffer, hexKey, reject, type CatalogState, type NeighborScope, type Neighborhood, type NeighborPeer,
  type NeighborSession, type RoomRecord, type Route, type NeighborEvent, type CatalogChange} from './catalog-types.ts';

export function opaque(value:unknown):string {
  if (typeof value !== 'string' || !value.length || value.length > 1024) reject('invalid');
  return value;
}
export function carried(state:CatalogState):RoomRecord[] {
  return state.proximityAvailable && state.nearbyEnabled ? [state.nearby,...state.rooms] : state.rooms;
}
export function carriers(room:RoomRecord, live:ReadonlyMap<string,NeighborSession>):string[] {
  if (room.wireKey !== NEARBY) return room.carriers;
  const keys: string[] = [];
  for (const [key, session] of live) if (session.nearby) keys.push(key);
  return keys;
}
// A room relay is a delivery path to this membership, never an addressable phone.
export function deliveryCarriers(room:RoomRecord, live:ReadonlyMap<string,NeighborSession>):string[] {
  const keys=[...carriers(room,live)];
  for (const [key, session] of live) if (session.relayChannelKey===room.channelKey) keys.push(key);
  return keys;
}
export function carrierOffer(state:CatalogState,key:string,session:NeighborSession,wireKey:string) {
  return session.relayChannelKey ? defaultOffer() : state.peers.find(peer=>peer.peerKey===key)?.offers[wireKey];
}
export type HashText = (text:string)=>Promise<string>;
export function scopedId(hash:HashText, scope:NeighborScope, namespace:string, channelKey:string, peerKey?:string) {
  return hash(JSON.stringify(['neighbor-v1',namespace,scope.user,scope.publisher,scope.appId,channelKey,peerKey ?? null]));
}

export class CatalogView {
  readonly state:CatalogState;
  readonly scope:NeighborScope;
  readonly live:ReadonlyMap<string,NeighborSession>;
  readonly hash:HashText;
  constructor(state:CatalogState, scope:NeighborScope, live:ReadonlyMap<string,NeighborSession>, hash:HashText) {
    this.state=state; this.scope=scope; this.live=live; this.hash=hash;
    hexKey(scope.publisher); opaque(scope.appId);
  }
  id(room:RoomRecord, peerKey?:string) {return scopedId(this.hash,this.scope,this.state.namespace,room.channelKey,peerKey);}
  async room(id:unknown):Promise<RoomRecord> {
    opaque(id);
    const choices = await Promise.all(carried(this.state).map(async room => ({room,id:await this.id(room)})));
    return choices.find(row => row.id === id)?.room ?? reject('not found');
  }
  async describe(room:RoomRecord):Promise<Neighborhood> {
    const id = await this.id(room), peers = deliveryCarriers(room,this.live);
    return {id,name:room.name,autoAccept:room.autoAccept,peers:peers.length,reachable:peers.filter(k => this.live.has(k)).length,
      address:'neighborhood://' + id,...(room.wireKey === NEARBY ? {} : {offer:room.offer})};
  }
  async peer(room:RoomRecord, key:string):Promise<NeighborPeer> {
    const id = await this.id(room,key), live=this.live.get(key), saved=this.state.peers.find(p=>p.peerKey===key);
    if (live?.relayChannelKey===room.channelKey) return {id,reachable:true,link:live.link,services:[]};
    const name = saved?.nickname ?? live?.name ?? saved?.name;
    return {id, ...(name ? {name}:{}), reachable:!!live, ...(live ? {link:live.link}:{}),
      services:saved?.offers[room.wireKey]?.services ?? [],address:'neighborhood://' + id};
  }
  async candidates(target:RoomRecord, ids?:unknown):Promise<{key:string; display:NeighborPeer}[]> {
    if (ids!==undefined && (!Array.isArray(ids) || ids.length>64)) reject('invalid');
    const remaining=Array.isArray(ids)?new Set(ids.map(opaque)):undefined;
    if (remaining?.size===0) return [];
    const matches=new Map<string,NeighborPeer>();
    // Room precedence matters when a peer occurs more than once. Limit simultaneous hashes to one room.
    const collect = async (room:RoomRecord) => {
      if (room.channelKey === target.channelKey) return;
      const peers = await Promise.all(carriers(room,this.live).map(async key => ({key, peer:await this.peer(room,key)})));
      for (const {key,peer} of peers) {
        if ((!remaining || remaining.delete(peer.id)) && !matches.has(key)) matches.set(key,peer);
      }
    };
    await carried(this.state).reduce((prior,room) => prior.then(() => collect(room)),Promise.resolve());
    if (remaining?.size) reject('not found');
    return Array.from(matches, ([key,display]) => ({key,display}));
  }
  async resolve(address:unknown):Promise<Route> {
    const needle=opaque(address);
    for (const room of carried(this.state)) {
      if ('neighborhood://'+await this.id(room) === needle) return this.route(room,deliveryCarriers(room,this.live));
      for (const key of carriers(room,this.live)) if ('neighborhood://'+await this.id(room,key) === needle) return this.route(room,[key],key);
    }
    return reject('not found');
  }
  private route(room:RoomRecord, keys:string[], peerKey?:string):Route {
    const peers=keys.flatMap(key => {
      const path=this.live.get(key);
      if (!path || (path.ephemeral && room.wireKey !== NEARBY)) return [];
      const offer=carrierOffer(this.state,key,path,room.wireKey);
      return [{peerKey:key,session:path.session,link:path.link,...(offer?{offer}:{})}];
    });
    return {channelKey:room.channelKey,wireKey:room.wireKey,...(peerKey?{peerKey}:{}),peers,offer:room.offer,muted:[...room.muted]};
  }
}

export async function projectChange(hash:HashText, scope:NeighborScope, namespace:string, event:CatalogChange):Promise<NeighborEvent> {
  const neighborhood=await scopedId(hash,scope,namespace,event.channelKey);
  if (event.type === 'neighborhood') return {type:event.type,change:event.change,neighborhood};
  return {type:event.type,change:event.change,neighborhood,peer:await scopedId(hash,scope,namespace,event.channelKey,event.peerKey)};
}
