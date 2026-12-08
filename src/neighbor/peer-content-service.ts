import {namesUpdateFile} from './update-file.ts';
import {MAX_HTML_BYTES} from '../napplets/artifact-limits.ts';
import {base64} from '@scure/base';
import type {NostrEvent} from 'nostr-tools/pure';
import {parseQueryFilters, type QueryFilter} from '../network/relay-query-contract.ts';
import type {NeighborCatalog} from './catalog.ts';
import {hexKey} from './catalog-types.ts';
import type {ConnectedPeer} from './control.ts';
import {checkContent, chunkBytes, idleMs, lifetimeMs, maxBytes, peerId, sizeOf, validTarget, type Message, type SendControl} from './peer-content-rpc.ts';

export type Delivery = 'peer'|'neighborhood';
type Mode = 'fetchBlob'|'fetchEvents'|'uploadBlob'|'fetchUpdateFile';
export type Hash = (bytes:Uint8Array<ArrayBuffer>)=>Promise<string>;
export interface OwnContent {
  events?:(peer:ConnectedPeer, filters:readonly QueryFilter[])=>Promise<readonly NostrEvent[]>;
  blob?:(peer:ConnectedPeer, digest:string)=>Promise<Uint8Array|null>;
}
const flag = {fetchBlob:'blobRead',fetchEvents:'relayRead',uploadBlob:'blobWrite'} as const;
export interface ContentPath {wireKey:string;scope:Delivery}
type TransferTarget=ContentPath & {mode:Mode;digest?:string};
export async function contentTarget(catalog:NeighborCatalog,peer:ConnectedPeer,target:TransferTarget,remote:boolean) {
  const {wireKey,scope,mode,digest}=target;
  peer.owner.assertActive();
  validTarget(wireKey,scope);
  checkContent(!peer.ephemeral);
  const room = await catalog.incomingRoute(peer.owner,peer.peerKey,peer.session,wireKey);
  peer.owner.assertActive();
  if (mode === 'fetchUpdateFile') {
    checkContent(scope === 'neighborhood' && !!digest);
    if (!remote && !await catalog.updates.hasFile(peer.owner,room.channelKey,hexKey(digest),'share')) throw Error('not found');
  } else {
    const offer = remote ? room.remoteOffer : room.offer;
    if (!offer?.[flag[mode]]) throw new Error('denied');
  }
  const ownRevision=mode==='fetchEvents' ? room.relayOwnRevision : mode==='fetchBlob' ? room.blobOwnRevision : undefined;
  return {channelKey:room.channelKey,ownRevision,...(scope === 'peer' ? {peerKey:peer.peerKey} : {})};
}
type Serving = {peer:ConnectedPeer; wireKey:string; scope:Delivery; mode:Mode; bytes:Uint8Array<ArrayBuffer>;
  source?:{channelKey:string; ownRevision?:string}; size:number; digest:string; next:number; step:number; busy:boolean; cancelled:boolean; expires:number; timer?:ReturnType<typeof setTimeout>};

async function activeTarget(catalog:NeighborCatalog,row:Serving) {
  const target=await contentTarget(catalog,row.peer,row,false);
  if(row.source)checkContent(row.source.channelKey===target.channelKey && row.source.ownRevision===target.ownRevision);
  return target;
}

async function open(catalog:NeighborCatalog,row:Serving,p:Message,hash:Hash,own:OwnContent) {
  const {peer,mode}=row;
  let manifest:NostrEvent|undefined;
  const target=await activeTarget(catalog,row);
  row.source=target;
  if(mode==='uploadBlob') {
    row.size=sizeOf(p.size);
    row.bytes=new Uint8Array(row.size);
  } else if(mode==='fetchUpdateFile') {
    const bytes=await catalog.updates.file(peer.owner,target.channelKey,row.digest,'share');
    if(!bytes)throw Error('not found');
    manifest=(await catalog.updates.list(peer.owner,target.channelKey,'share')).find(event=>namesUpdateFile(event,row.digest));
    if (!manifest) throw Error('not found');
    row.bytes=bytes;
  } else if(mode==='fetchBlob') {
    const blob=await catalog.content.getOfferedBlob(peer.owner,target,row.digest,peer,own.blob && (id=>own.blob!(peer,id)));
    if(!blob)throw new Error('not found');
    row.bytes=blob;
  } else {
    const query=parseQueryFilters(p.filters,200);
    const events=await catalog.content.queryOffered(peer.owner,target,query,peer,own.events && (filters=>own.events!(peer,filters)));
    row.bytes=new TextEncoder().encode(JSON.stringify(events));
    sizeOf(row.bytes.length);
    row.digest=await hash(row.bytes);
  }
  // An Own lookup or hash can overlap a committed change to the room's sharing choice.
  if(mode==='fetchBlob' || mode==='fetchEvents')await activeTarget(catalog,row);
  row.size=sizeOf(row.bytes.length,mode==='fetchUpdateFile'?MAX_HTML_BYTES:maxBytes);
  return {size:row.size,digest:row.digest,...(manifest && {manifest})};
}
async function advance(catalog:NeighborCatalog,row:Serving,p:Message,hash:Hash) {
  const {peer,mode}=row;
  const target=await activeTarget(catalog,row);
  checkContent(sizeOf(p.offset, mode==='fetchUpdateFile'?MAX_HTML_BYTES:maxBytes)===row.next);
  if(p.op==='commit') {
    checkContent(mode==='uploadBlob' && row.next===row.size && await hash(row.bytes)===row.digest && !row.cancelled);
    await catalog.content.putBlob(peer.owner,target,row.digest,row.bytes,peer);
    return {done:true};
  }
  const length=Math.min(chunkBytes,row.size-row.next);
  checkContent(length>0);
  if(mode==='uploadBlob') {
    checkContent(p.op==='write' && typeof p.data==='string' && p.data.length===4*Math.ceil(length/3));
    const block=base64.decode(p.data);
    checkContent(block.length===length);
    row.bytes.set(block,row.next);
    row.next+=length;
    return {offset:row.next};
  }
  checkContent(p.op==='read');
  const data=base64.encode(row.bytes.subarray(row.next,row.next+length));
  row.next+=length;
  return {data,offset:row.next};
}

export function createContentService(send:SendControl, hash:Hash, own:OwnContent={}) {
  const serving = new Map<string,Serving>();
  function drop(tag:string,row:Serving,force=false) {
    if (serving.get(tag) !== row) return;
    row.cancelled=true;
    clearTimeout(row.timer);
    if(force || !row.busy)serving.delete(tag);
  }
  function touch(tag:string,row:Serving) {
    checkContent(serving.get(tag) === row && !row.cancelled && Date.now()<row.expires);
    clearTimeout(row.timer);
    row.timer=setTimeout(()=>drop(tag,row),Math.min(idleMs,row.expires-Date.now()));
  }
  function reserve(peer:ConnectedPeer,p:Message,tag:string):Serving {
    checkContent(p.step===0 && p.op==='open' && !serving.has(tag) && serving.size<4 &&
      [...serving.values()].filter(row=>row.peer.session===peer.session).length<2);
    validTarget(p.wireKey,p.scope);
    const mode=p.mode;
    checkContent(mode==='fetchBlob' || mode==='fetchEvents' || mode==='uploadBlob' || mode==='fetchUpdateFile');
    const row:Serving={peer,wireKey:p.wireKey as string,scope:p.scope as Delivery,mode,
      bytes:new Uint8Array(0),size:0,digest:mode==='fetchEvents'?'':hexKey(p.digest),next:0,step:0,busy:false,cancelled:false,expires:Date.now()+lifetimeMs};
    serving.set(tag,row);
    return row;
  }
  async function receive(catalog:NeighborCatalog,peer:ConnectedPeer,p:Message) {
    checkContent(typeof p.id==='string' && /^[0-9a-f]{32}$/.test(p.id));
    const step=sizeOf(p.step,Math.ceil(Math.max(maxBytes,MAX_HTML_BYTES)/chunkBytes)+2), tag=peerId(peer)+p.id;
    let row=serving.get(tag);
    if(p.op==='close') {if(row)drop(tag,row);return;}
    if(row?.busy)return;
    const reply={type:'content',op:'reply',id:p.id,step};
    try {
      peer.owner.assertActive();
      row ??= reserve(peer,p,tag);
      checkContent(!row.busy && row.step===step);
      row.busy=true;
      touch(tag,row);
      const value=step===0 ? await open(catalog,row,p,hash,own) : await advance(catalog,row,p,hash);
      touch(tag,row);
      peer.owner.assertActive();
      row.step++;
      row.busy=false;
      if(p.op==='commit')drop(tag,row);
      await send(peer.session,{...reply,ok:true,...value});
    } catch(error) {
      if(row)drop(tag,row,true);
      await send(peer.session,{...reply,ok:false,error:error instanceof Error && error.message==='not found'?'not found':'denied'}).catch(()=>{});
    }
  }
  function close(session:string) {
    for(const [tag,row] of serving)if(row.peer.session===session)drop(tag,row);
  }
  return {receive,close};
}
