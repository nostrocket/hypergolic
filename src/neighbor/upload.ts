import type {ApprovalOrigin} from '../security/approval-service.ts';
import {UploadError} from '../uploads/upload-contract.ts';
import type {NeighborCatalog} from './catalog.ts';
import {NEARBY, type NeighborOwner} from './catalog-types.ts';
import type {ConnectedPeer} from './control.ts';

type Address = {origin:ApprovalOrigin; destination:string; assertActive():void};
export interface NeighborUpload extends Address {
  bytes:Uint8Array<ArrayBuffer>; digest:string; claim():boolean; progress(sent:number):void;
}
export interface NeighborUploadPort {
  review(target:Address,revoked:()=>void):Promise<{label:string;stop():void}>;
  put(upload:NeighborUpload):Promise<void>;
}
type Send = (catalog:NeighborCatalog, peer:ConnectedPeer, path:{wireKey:string;scope:'neighborhood'|'peer'},
  digest:string, bytes:Uint8Array, callbacks:{progress:(acknowledged:number)=>void;check:()=>void})=>Promise<void>;
type Connected = (owner:NeighborOwner,peerKey:string,session:string)=>ConnectedPeer|undefined;
export function createNeighborUploads(open:()=>Promise<NeighborCatalog>, connected:Connected, send:Send,
  checkRegistration:(origin:ApprovalOrigin)=>void):NeighborUploadPort {
  function scope(target:Address) {
    const {user,publisher,appId}=target.origin;
    const assertActive=()=>{
      target.assertActive();
      try {checkRegistration(target.origin);} catch {throw new UploadError('revoked');}
    };
    assertActive();return {user,publisher,appId,assertActive};
  }
  return {
    async review(target,revoked) {
      const owner=scope(target),catalog=await open();
      return catalog.reviewUploadDestination(owner,target.destination,revoked);
    },
    async put(upload) {
      const owner=scope(upload),catalog=await open();
      const route=await catalog.resolve(owner,upload.destination);
      const peers=route.peers.flatMap(peer=>{
        if(!(peer.offer?.blobWrite ?? route.wireKey===NEARBY))return [];
        const link=connected(owner,peer.peerKey,peer.session);
        return link && !link.ephemeral?[link]:[];
      });
      if(!peers.length)throw new UploadError('upload failed');
      owner.assertActive();
      if(!upload.claim())throw new UploadError('policy denied');
      // Retain exactly the approved bytes under the selected group or direct address.
      await catalog.content.putBlob(owner,route,upload.digest,upload.bytes);
      let confirmed=false,acknowledged=0;
      const progress=(sent:number)=>{
        if(sent>acknowledged){owner.assertActive();acknowledged=sent;upload.progress(sent);}
      };
      // Two peer transfers per upload fit the shared peer RPC and native upload quotas.
      const transferNext=async():Promise<void>=>{
        const peer=peers.shift();
        if(!peer)return;
        let retired=false;
        const active=()=>{
          owner.assertActive();
          if (retired) throw new UploadError('revoked');
          peer.owner.assertActive();
        };
        const checked={...peer,owner:{user:owner.user,assertActive:active}};
        let stop:(()=>void)|undefined;
        try {
          stop=await catalog.watchUploadPeer(owner,upload.destination,peer,()=>{retired=true;});
          active();
          await send(catalog,checked,{wireKey:route.wireKey,scope:route.peerKey?'peer':'neighborhood'},upload.digest,upload.bytes,
            {progress:sent=>{active();progress(sent);},check:active});
          active();
          confirmed=true;
        } catch (error) {
          owner.assertActive();
          if (route.peerKey && (retired || error instanceof UploadError && error.code==='revoked')) throw new UploadError('revoked');
        } finally {stop?.();}
        await transferNext();
      };
      await Promise.all([transferNext(),transferNext()]);
      owner.assertActive();
      if(!confirmed)throw new UploadError('outcome unknown');
    },
  };
}
