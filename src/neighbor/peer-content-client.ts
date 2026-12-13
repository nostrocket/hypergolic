import {verifyUpdateFileManifest,verifyUpdateFileBytes} from './update-file.ts';
import {MAX_HTML_BYTES} from '../napplets/artifact-limits.ts';
import {base64} from '@scure/base';
import {parseQueryFilters, selectQueryEvents, verifyQueryEvent} from '../network/relay-query-contract.ts';
import type {NeighborCatalog} from './catalog.ts';
import {hexKey,NeighborError} from './catalog-types.ts';
import {UploadError} from '../uploads/upload-contract.ts';
import type {ConnectedPeer} from './control.ts';
import {checkContent, chunkBytes, createContentRequests, sizeOf, type Message, type SendControl} from './peer-content-rpc.ts';
import {contentTarget, createContentService, type ContentPath, type Delivery, type Hash, type OwnContent} from './peer-content-service.ts';

async function transferChunks(size:number,step:(offset:number,end:number)=>Promise<number>) {
  let offset=0;
  while (offset<size) {
    const end=Math.min(offset+chunkBytes,size);
    offset=await step(offset,end);
    checkContent(offset===end);
  }
}

function createDownloader(requests:ReturnType<typeof createContentRequests>, hash:Hash) {
  return async function download(catalog:NeighborCatalog,peer:ConnectedPeer,path:ContentPath,mode:'fetchBlob'|'fetchEvents'|'fetchUpdateFile',params:Message, verified?:()=>void|Promise<void>) {
    const active=()=>contentTarget(catalog,peer,{...path,mode,digest:typeof params.digest==='string'?params.digest:undefined},true);
    await active();
    return requests.transfer(peer,async call=>{
      const opened=await call({op:'open',mode,...path,...params});
      const digest=hexKey(opened.digest);
      if(mode!=='fetchEvents')checkContent(digest===params.digest);
      const manifest=mode==='fetchUpdateFile' ? await verifyUpdateFileManifest(opened.manifest,digest) : undefined;
      const size=sizeOf(opened.size, mode==='fetchUpdateFile' ? MAX_HTML_BYTES : undefined);
      if (manifest) {
        checkContent(manifest.expectedHtmlHash===digest || size<=768*1024);
        await active();
        await verified?.();
      }
      const bytes=new Uint8Array(size);
      await transferChunks(bytes.length,async(offset,end)=>{
        await active();
        const length=end-offset;
        const reply=await call({op:'read',offset});
        checkContent(reply.offset===offset+length && typeof reply.data==='string' && reply.data.length===4*Math.ceil(length/3));
        const data=base64.decode(reply.data);
        checkContent(data.length===length);
        bytes.set(data,offset);
        return reply.offset;
      });
      checkContent(await hash(bytes)===digest);
      if (manifest) await verifyUpdateFileBytes(manifest,digest,bytes);
      return {bytes,target:await active()};
    });
  }
}

export function createPeerContent(send:SendControl, random:()=>string, hash:Hash, own?:OwnContent) {
  const requests=createContentRequests(send,random), service=createContentService(send,hash,own);
  const download = createDownloader(requests,hash);
  async function fetchBlob(catalog:NeighborCatalog,peer:ConnectedPeer,wireKey:string,scope:Delivery,digest:string) {
    const {bytes,target}=await download(catalog,peer,{wireKey,scope},'fetchBlob',{digest:hexKey(digest)});
    await catalog.content.acceptFetchedBlob(peer.owner,target,digest,bytes,peer);
    return bytes;
  }
  async function fetchEvents(catalog:NeighborCatalog,peer:ConnectedPeer,wireKey:string,scope:Delivery,filters:unknown) {
    const query=parseQueryFilters(filters,200);
    const {bytes}=await download(catalog,peer,{wireKey,scope},'fetchEvents',{filters:query});
    const parsed:unknown=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
    checkContent(Array.isArray(parsed) && parsed.length<=200);
    const route=await catalog.incomingRoute(peer.owner,peer.peerKey,peer.session,wireKey);
    const muted=new Set(route.muted);
    const rows=parsed.flatMap(raw=>{const event=verifyQueryEvent(raw,query);return muted.has(event.pubkey)?[]:[event];});
    checkContent(rows.every(event=>!JSON.stringify(event).toLowerCase().includes('neighborhood:')));
    return selectQueryEvents(rows,query).map(row=>row.event);
  }
  async function uploadBlob(catalog:NeighborCatalog,peer:ConnectedPeer,path:ContentPath,digest:string,input:Uint8Array,
    callbacks:{progress?:(sent:number)=>void;check?:()=>void}={}) {
    const {wireKey,scope}=path;
    const {progress,check=()=>{}}=callbacks;
    const route = () => contentTarget(catalog,peer,{...path,mode:'uploadBlob'},true);
    const active=async(expectedChannel?:string)=>{
      check();
      const current=await route().catch(error=>{
        if ((error instanceof NeighborError && error.code==='not found') || (error instanceof Error && error.message==='denied')) {
          throw new UploadError('revoked');
        }
        throw error;
      });
      check();
      if (expectedChannel!==undefined && current.channelKey!==expectedChannel) throw new UploadError('revoked');
      return current.channelKey;
    };
    const initialChannel=await active();
    sizeOf(input.byteLength);
    const bytes=new Uint8Array(input);
    checkContent(await hash(bytes)===hexKey(digest));
    return requests.transfer(peer,async call=>{
      await active(initialChannel);
      const opened=await call({op:'open',mode:'uploadBlob',wireKey,scope,digest,size:bytes.length});
      checkContent(opened.size===bytes.length && opened.digest===digest);
      await transferChunks(bytes.length,async(offset,end)=>{
        await active(initialChannel);
        const reply=await call({op:'write',offset,data:base64.encode(bytes.subarray(offset,end))});
        checkContent(reply.offset===end);
        await active(initialChannel);
        progress?.(end);
        return reply.offset;
      });
      await active(initialChannel);
      const reply=await call({op:'commit',offset:bytes.length});
      checkContent(reply.done===true);
      await active(initialChannel);
    });
  }
  async function receivePeerContent(catalog:NeighborCatalog,peer:ConnectedPeer,payload:Message) {
    if(payload.type!=='content')return false;
    peer.owner.assertActive();
    if(peer.ephemeral)return false;
    if(payload.op==='reply')requests.reply(peer,payload);
    else await service.receive(catalog,peer,payload);
    return true;
  }
  function closePeerContent(session:string) { requests.close(session);service.close(session); }
  const fetchUpdateFile=async(catalog:NeighborCatalog,peer:ConnectedPeer,wireKey:string,digest:string,verified?:()=>void|Promise<void>)=>
    (await download(catalog,peer,{wireKey,scope:'neighborhood'},'fetchUpdateFile',{digest:hexKey(digest)},verified)).bytes;
  return {fetchBlob,fetchEvents,fetchUpdateFile,uploadBlob,receivePeerContent,closePeerContent};
}
