import type {NativeRegistration} from '../runtime/capability-protocol.ts';
import {ResourceError} from '../resources/resource-contract.ts';
import type {NeighborCatalog} from './catalog.ts';
import type {NeighborScope,Route} from './catalog-types.ts';
import type {ConnectedPeer} from './control.ts';

type Sources={
  catalog():Promise<NeighborCatalog>;
  connected(scope:NeighborScope,key:string,session:string):ConnectedPeer|undefined;
  blob(catalog:NeighborCatalog,peer:ConnectedPeer,wire:string,scope:'peer'|'neighborhood',hash:string):Promise<Uint8Array<ArrayBuffer>>;
  update(catalog:NeighborCatalog,peer:ConnectedPeer,wire:string,hash:string,verified:()=>void):Promise<Uint8Array<ArrayBuffer>>;
};
type Read={bytes:Uint8Array<ArrayBuffer>;updateFile?:boolean;validate?:()=>Promise<void>};
async function localUpdate(catalog:NeighborCatalog,scope:NeighborScope,route:Route,hash:string):Promise<Read|null>{
  if(route.peerKey)return null;
  for(const mode of ['share','get'] as const){
    if(!await catalog.updates.hasFile(scope,route.channelKey,hash,mode))continue;
    const lease=await catalog.updates.lease(scope,route.channelKey,mode);
    const body=await catalog.updates.file(scope,route.channelKey,hash,mode);
    if(body)return {bytes:body,updateFile:true,validate:async()=>{
      lease();if(!await catalog.updates.hasFile(scope,route.channelKey,hash,mode))throw new ResourceError('blocked-by-policy');
      lease();
    }};
  }
  return null;
}
async function viaPeer(sources:Sources,catalog:NeighborCatalog,scope:NeighborScope,route:Route,hash:string,active:()=>void,verified:()=>void):Promise<Read|null>{
  for(const remote of route.peers){
    active();
    const connection=sources.connected(scope,remote.peerKey,remote.session);
    if(!connection || connection.ephemeral)continue;
    const peer={...connection,owner:{user:scope.user,assertActive(){active();connection.owner.assertActive();}}};
    if(!route.peerKey){
      let authenticated = false;
      try{
        const bytes=await sources.update(catalog,peer,route.wireKey,hash,()=>{
          authenticated = true;
          peer.owner.assertActive();
          verified();
        });
        return {bytes,updateFile:true};
      }catch(error){
        active();
        if (authenticated) throw error;
      }
    }
    if(remote.offer && !remote.offer.blobRead)continue;
    try{return {bytes:await sources.blob(catalog,peer,route.wireKey,route.peerKey?'peer':'neighborhood',hash)};}
    catch{active();}
  }
  return null;
}
export function createNeighborReader(sources:Sources) {
  return async(registration:NativeRegistration,addresses:readonly string[],hash:string,active:()=>void,registrationActive:()=>void,verified?:(address:string)=>void)=>{
    active();
    if(registration.fixture!=='published' || !registration.domains.includes('resource') || !registration.domains.includes('neighbor'))throw new ResourceError('blocked-by-policy');
    const {user,publisher,appId}=registration,scope={user,publisher,appId,assertActive:active};
    const registered={...scope,assertActive:registrationActive},catalog=await sources.catalog();
    const routes=await Promise.all(addresses.map(address=>catalog.resolve(scope,address).catch(()=>{throw new ResourceError('blocked-by-policy');})));
    for(const [index,route] of routes.entries()){
      const revalidateRoute=async()=>{
        registrationActive();
        const current=await catalog.resolve(registered,addresses[index]!).catch(()=>{throw new ResourceError('revoked');});
        if(current.channelKey!==route.channelKey || current.peerKey!==route.peerKey)throw new ResourceError('revoked');
      };
      // A signed version can serve its declared files without a blanket file-sharing offer.
      const read=async()=>{
        const update=await localUpdate(catalog,registered,route,hash);
        if (update) return update;
        const regular=await catalog.content.getBlob(scope,route,hash);
        return regular?{bytes:regular}:viaPeer(sources,catalog,registered,route,hash,active,()=>verified?.(addresses[index]!));
      };
      let found:Read|null;
      try {found=await read();} finally {await revalidateRoute();}
      if(!found)continue;
      const validate=found.validate;
      const revalidate=async()=>{
        await revalidateRoute();
        if (validate) try {await validate();} catch {throw new ResourceError('revoked');}
        registrationActive();
      };
      active();await revalidate();active();
      return {bytes:found.bytes, ...(found.updateFile?{updateFile:true as const}:{}),revalidate};
    }
    throw new ResourceError('not-found');
  };
}
let nativeReader:Promise<ReturnType<typeof createNeighborReader>>|undefined;
export async function readNeighborBlob(...args:Parameters<ReturnType<typeof createNeighborReader>>) {
  nativeReader??=Promise.all([import('./catalog-native.ts'),import('./link-service.ts'),import('./peer-content.ts')])
    .then(([catalog,links,peer])=>createNeighborReader({catalog:catalog.getNeighborCatalog,connected:links.connectedNeighbor,
      blob:peer.fetchBlob,update:peer.fetchUpdateFile})).catch(error=>{nativeReader=undefined;throw error;});
  return (await nativeReader)(...args);
}
