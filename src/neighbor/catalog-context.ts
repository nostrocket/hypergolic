import {createCatalogContent,type HashBytes} from './catalog-content.ts';
import type {CatalogStorage} from './catalog-storage.ts';
import {carried,carriers,CatalogView,projectChange,type HashText} from './catalog-view.ts';
import {NEARBY,hexKey,reject,validName,type CatalogChange,type CatalogState,type NeighborEvent,
  type NeighborInvitation,type NeighborOwner,type NeighborScope,type NeighborSession,type Route} from './catalog-types.ts';
import {createUpdateCatalog} from './update-catalog.ts';

interface Listener {
  scope:NeighborScope; handler:(event:NeighborEvent)=>void; tail:Promise<void>;
}

type PendingMutation<T> = {value:T; state:CatalogState; changes:CatalogChange[]; links:Map<string,NeighborSession>};
type RoutePermission = 'relayWrite'|'blobWrite';
type RoutePeer = Pick<Route['peers'][number],'peerKey'|'session'>;
type Edit<T> = (state:CatalogState, changes:CatalogChange[], links:Map<string,NeighborSession>)=>Promise<T>;

function validateTicket(ticket:NeighborInvitation & {token:string}):void {
  if (!ticket || typeof ticket !== 'object' || typeof ticket.autoAccept !== 'boolean') reject('invalid');
  hexKey(ticket.token); hexKey(ticket.wireKey); validName(ticket.name);
}

function createRouteWatches() {
  type RouteWatch = {user:string; route:Pick<Route,'channelKey'|'peerKey'>; retired:()=>void;
    carrier?:{permission:RoutePermission; peers:readonly RoutePeer[]}};
  const routeWatches=new Set<RouteWatch>();
  function watchRouteRemoval(owner:NeighborOwner, route:Pick<Route,'channelKey'|'peerKey'>, retired:()=>void, carrier?:RouteWatch['carrier']) {
    owner.assertActive();
    const watch={user:owner.user,route,retired,carrier};
    routeWatches.add(watch);
    return ()=>{routeWatches.delete(watch);};
  }
  function retireWatchedRoutes(user?:string,state?:CatalogState,links:ReadonlyMap<string,NeighborSession>=new Map()) {
    if (!routeWatches.size) return;
    const rooms=new Map(state ? carried(state).map(room=>[room.channelKey,room]) : []);
    const accountPeers=new Map(state?.peers.map(peer=>[peer.peerKey,peer]));
    const roomMembers=new Map<string,ReadonlySet<string>>();
    for (const watch of routeWatches) {
      if (user!==undefined && watch.user!==user) continue;
      const room=rooms.get(watch.route.channelKey);
      if (room) {
        let keys=roomMembers.get(room.channelKey);
        if (!keys) {
          keys=new Set(carriers(room,links));
          roomMembers.set(room.channelKey,keys);
        }
        const members=keys;
        const {peerKey}=watch.route;
        const carrier=watch.carrier;
        if ((!peerKey || members.has(peerKey)) && (!carrier || carrier.peers.every(peer=>{
          const offer=accountPeers.get(peer.peerKey)?.offers[room.wireKey];
          return members.has(peer.peerKey) && links.get(peer.peerKey)?.session===peer.session &&
            (offer?.[carrier.permission] ?? room.wireKey===NEARBY);
        }))) continue;
      }
      routeWatches.delete(watch);
      try {watch.retired();} catch { /* The committed change still retires other watchers. */ }
    }
  }
  return {watchRouteRemoval,retireWatchedRoutes};
}

export function createCatalogContext(storage:CatalogStorage, hash:HashText, random:()=>string, services:readonly string[]=[], hashBytes:HashBytes=async()=>reject('unsupported'),readUpdateBody?:Parameters<typeof createUpdateCatalog>[2]) {
  const live=new Map<string,Map<string,NeighborSession>>();
  const observers=new Set<Listener>();
  const {watchRouteRemoval,retireWatchedRoutes}=createRouteWatches();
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
        return {value,changes,state,links};
      });
      if(result.links.size) live.set(owner.user,result.links); else live.delete(owner.user);
      // Revoke before another queued edit can restore the same route or offer.
      retireWatchedRoutes(owner.user,result.state,result.links);
      notify(owner.user,result.state.namespace,result.changes);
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
    storage, random, services, content, updates, read, edit, view, notify, observers, live, serial, namedKey, verifyTicket, revokeUpdates, watchRouteRemoval, retireWatchedRoutes,
    close:async()=>{closed=true;revokeUpdates();await tail;revokeUpdates();observers.clear();retireWatchedRoutes();live.clear();await storage.close();},
  };
}
export type CatalogContext = ReturnType<typeof createCatalogContext>;


export function accountOperations({storage, observers, live, serial, revokeUpdates, retireWatchedRoutes}: CatalogContext) {
  return {
    markIdentityErasure:storage.markErasure,
    reconcileIdentityErasures:async(vault:string,accounts:readonly string[],nativePending:string|null,eraseKey:(account:string)=>Promise<void>,eraseData:(account:string)=>Promise<void>)=>{
      const present=new Set(accounts.map(hexKey));
      if(!present.size)reject('invalid');
      const pending=await storage.pendingErasures(vault);
      await Promise.all(pending.map(async({user})=>{
        if(nativePending===user)return;
        if(!present.has(user)){
          const owner={user,assertActive(){}};
          await serial(owner,async()=>{
            // Native key erasure and local data cleanup are idempotent. Retain the marker until both succeed.
            await eraseKey(user);await storage.erase(owner);live.delete(user);revokeUpdates(user);retireWatchedRoutes(user);
            for(const observer of observers)if(observer.scope.user===user)observers.delete(observer);
          });
          await eraseData(user);
        }
        await storage.finishErasure(vault,user);
      }));
    },
    clearAccount:(owner:NeighborOwner)=>serial(owner,async()=>{
      await storage.erase(owner);live.delete(owner.user);revokeUpdates(owner.user);retireWatchedRoutes(owner.user);
      for(const listener of observers)if(listener.scope.user===owner.user)observers.delete(listener);
    }),
  };
}
