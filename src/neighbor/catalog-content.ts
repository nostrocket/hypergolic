import type {NostrEvent} from 'nostr-tools/pure';
import {parseQueryFilters, selectQueryEvents, verifyQueryEvent, type QueryFilter} from '../network/relay-query-contract.ts';
import type {Access} from '../storage/connection.ts';
import {utf8Bytes} from '../storage/codec.ts';
import {carried, carriers, deliveryCarriers} from './catalog-view.ts';
import {hexKey, NEARBY, reject, type CatalogState, type NeighborOwner, type NeighborSession, type RoomRecord} from './catalog-types.ts';

export interface ContentTarget {channelKey:string; peerKey?:string}
export interface ContentPeer {peerKey:string; session:string}
export type HashBytes = (bytes:Uint8Array<ArrayBuffer>)=>Promise<string>;
export type ContentAccess = <T>(owner:NeighborOwner,action:(state:CatalogState,live:ReadonlyMap<string,NeighborSession>,io:Access)=>Promise<T>)=>Promise<T>;
type Kind = 'event'|'blob';
interface Context {user:string; target:ContentTarget; room:RoomRecord; io:Access}
const maxBlobBytes=10*1024*1024, maxAccountBytes=32*1024*1024, maxObjects=2048, maxEventsPerTarget=256;

function authorize(target:ContentTarget,state:CatalogState,links:ReadonlyMap<string,NeighborSession>,source?:ContentPeer):RoomRecord {
  const room=carried(state).find(r=>r.channelKey===target.channelKey);
  if(!room)return reject('not found');
  if(target.peerKey!==undefined && !carriers(room,links).includes(target.peerKey)) reject('not found');
  if(source) {
    const path=links.get(source.peerKey);
    if(!path || path.session!==source.session || !deliveryCarriers(room,links).includes(source.peerKey) ||
      (path.ephemeral && room.wireKey!==NEARBY) || (target.peerKey!==undefined && target.peerKey!==source.peerKey)) reject('denied');
  }
  return room;
}
function validateEvent(input:unknown):NostrEvent {
  let event:NostrEvent;
  try {event=verifyQueryEvent(input,[{}]);} catch {return reject('invalid');}
  if(JSON.stringify(event).toLowerCase().includes('neighborhood:')) reject('invalid');
  return event;
}
async function addOrigin(io:Access,object:number,source:string) {
  const [count]=await io.all<{n:number}>('SELECT count(*) AS n FROM neighbor_origins WHERE object = ?',object);
  if(count.n<128) await io.run('INSERT OR IGNORE INTO neighbor_origins(object,source) VALUES(?,?)',object,source);
}
async function put(c:Context,kind:Kind,id:string,body:string|Uint8Array,size:number,source:string) {
  const key=[c.user,c.target.channelKey,c.target.peerKey??'',kind,id];
  const where='user=? AND channel=? AND peer=? AND kind=? AND digest=?';
  const [existing]=await c.io.all<{id:number}>('SELECT id FROM neighbor_objects WHERE '+where,...key);
  if(existing){await addOrigin(c.io,existing.id,source);return false;}
  const [usage]=await c.io.all<{n:number;bytes:number}>('SELECT count(*) AS n,coalesce(sum(size),0) AS bytes FROM neighbor_objects WHERE user=?',c.user);
  if(usage.n>=maxObjects || usage.bytes+size>maxAccountBytes) reject('denied');
  if(kind==='event') {
    const [room]=await c.io.all<{n:number}>('SELECT count(*) AS n FROM neighbor_objects WHERE user=? AND channel=? AND peer=? AND kind=?',...key.slice(0,4));
    if(room.n>=maxEventsPerTarget){
      await c.io.run('DELETE FROM neighbor_objects WHERE id=(SELECT min(id) FROM neighbor_objects WHERE user=? AND channel=? AND peer=? AND kind=?)',...key.slice(0,4));
    }
  }
  await c.io.run('INSERT INTO neighbor_objects(user,channel,peer,kind,digest,body,size) VALUES(?,?,?,?,?,?,?)',...key,body,size);
  const [added]=await c.io.all<{id:number}>('SELECT id FROM neighbor_objects WHERE '+where,...key);
  await addOrigin(c.io,added.id,source);
  return true;
}

function filters(input:unknown) {
  try{return parseQueryFilters(input,200);}catch{return reject('invalid');}
}
async function eventRows(c:Context):Promise<NostrEvent[]> {
  const rows=await c.io.all<{body:string}>('SELECT body FROM neighbor_objects WHERE user=? AND channel=? AND peer=? AND kind=? ORDER BY id DESC LIMIT 256',c.user,c.target.channelKey,c.target.peerKey??'','event');
  const muted = new Set(c.room.muted);
  const events: NostrEvent[] = [];
  for (const row of rows) {
    const event = JSON.parse(row.body) as NostrEvent;
    if (!muted.has(event.pubkey)) events.push(event);
  }
  return events;
}
function select(events:NostrEvent[],query:readonly QueryFilter[]):NostrEvent[] {
  const byId=new Map(events.map(e=>[e.id,e]));
  // SQLite holds previously verified events. Verify the returned copies before crossing the boundary.
  return selectQueryEvents(Array.from(byId.values()),query).map(row=>validateEvent(row.event));
}
async function checkedBlob(hash:HashBytes,digest:string,bytes:Uint8Array):Promise<Uint8Array<ArrayBuffer>> {
  hexKey(digest);
  if(!(bytes instanceof Uint8Array) || bytes.byteLength>maxBlobBytes) reject('invalid');
  const copy=new Uint8Array(bytes);
  if(await hash(copy)!==digest)reject('invalid');
  return copy;
}
async function blob(c:Context,hash:HashBytes,digest:string) {
  const [row]=await c.io.all<{body:Uint8Array}>('SELECT body FROM neighbor_objects WHERE user=? AND channel=? AND peer=? AND kind=? AND digest=?',c.user,c.target.channelKey,c.target.peerKey??'','blob',hexKey(digest));
  return row?checkedBlob(hash,digest,row.body):null;
}
export function createCatalogContent(access:ContentAccess, hash:HashBytes) {
  async function withTarget<T>(owner:NeighborOwner,target:ContentTarget,source:ContentPeer|undefined,run:(context:Context)=>Promise<T>) {
    return access(owner,(state,links,io)=>run({user:owner.user,target,room:authorize(target,state,links,source),io}));
  }
  function insertBlob(owner:NeighborOwner,target:ContentTarget,digest:string,bytes:Uint8Array,source?:ContentPeer,fetched=false) {
    return withTarget(owner,target,source,async c=>{
      if(source && !fetched && !c.room.offer.blobWrite)reject('denied');
      const body=await checkedBlob(hash,digest,bytes);
      return put(c,'blob',digest,body,body.length,source?.peerKey??'');
    });
  }
  return {
    putEvent:(owner:NeighborOwner,target:ContentTarget,input:unknown,source?:ContentPeer)=>withTarget(owner,target,source,async c=>{
      if(source && !c.room.offer.relayWrite)reject('denied');
      const event=validateEvent(input);
      if(c.room.muted.includes(event.pubkey))reject('denied');
      const body=JSON.stringify(event);
      return put(c,'event',event.id,body,utf8Bytes(body),source?.peerKey??'');
    }),
    query:(owner:NeighborOwner,target:ContentTarget,input:unknown)=>withTarget(owner,target,undefined,async c=>{
      const query=filters(input);
      return select(await eventRows(c),query);
    }),
    queryOffered:(owner:NeighborOwner,target:ContentTarget,input:unknown,requester:ContentPeer,readOwn?:(query:readonly QueryFilter[])=>Promise<readonly NostrEvent[]>)=>
      withTarget(owner,target,requester,async c=>{
        if(!c.room.offer.relayRead)reject('denied');
        const query=filters(input), events=await eventRows(c);
        if(c.room.offer.relayOwn && readOwn){
          const extra=await readOwn(query);
          if(extra.length>200)reject('denied');
          const muted = new Set(c.room.muted);
          for(const row of extra){const event=validateEvent(row);if(!muted.has(event.pubkey))events.push(event);}
        }
        return select(events,query);
      }),
    putBlob:(owner:NeighborOwner,target:ContentTarget,digest:string,bytes:Uint8Array,source?:ContentPeer)=>
      insertBlob(owner,target,digest,bytes,source),
    acceptFetchedBlob:(owner:NeighborOwner,target:ContentTarget,digest:string,bytes:Uint8Array,source:ContentPeer)=>
      insertBlob(owner,target,digest,bytes,source,true),
    getBlob:(owner:NeighborOwner,target:ContentTarget,digest:string)=>withTarget(owner,target,undefined,c=>blob(c,hash,digest)),
    getOfferedBlob:(owner:NeighborOwner,target:ContentTarget,digest:string,requester:ContentPeer,readOwn?:(hash:string)=>Promise<Uint8Array|null>)=>
      withTarget(owner,target,requester,async c=>{
        if(!c.room.offer.blobRead)reject('denied');
        const local=await blob(c,hash,digest);
        if(local || !c.room.offer.blobOwn || !readOwn)return local;
        const own=await readOwn(digest);
        return own?checkedBlob(hash,digest,own):null;
      }),
  };
}
