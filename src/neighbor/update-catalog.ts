import type {NostrEvent} from 'nostr-tools/pure';
import type {NativePublishedBody} from '../napplets/native-published-body.ts';
import {assertVerifiedArtifact,nativeBodyOf,verifyArtifact,verifyManifest,MAX_HTML_BYTES,type VerifiedNappletArtifact} from '../napplets/verified-artifact.ts';
import {verifiedLaunchMetadata} from '../napplets/verified-launch-metadata.ts';
import {classifyResourceBytes} from '../resources/resource-mime.ts';
import type {Access} from '../storage/connection.ts';
import {utf8Bytes} from '../storage/codec.ts';
import type {HashBytes} from './catalog-content.ts';
import {carried} from './catalog-view.ts';
import {hexKey,reject,type CatalogState,type NeighborOwner,type RoomRecord} from './catalog-types.ts';

export type UpdateMode='share'|'get';
type ReadNativeBody=(owner:NeighborOwner,body:NativePublishedBody)=>Promise<Uint8Array>;
type Operation<T>=(state:CatalogState,io:Access)=>Promise<T>;
type WithStore=<T>(owner:NeighborOwner,edit:boolean,run:Operation<T>)=>Promise<T>;
const maxPackages=64,maxAccountBytes=64*1024*1024,maxIconBytes=768*1024;
export const updateSchema=`CREATE TABLE neighbor_updates (id INTEGER PRIMARY KEY, user TEXT NOT NULL REFERENCES neighbor_accounts(user) ON DELETE CASCADE,
 channel TEXT NOT NULL, mode TEXT NOT NULL CHECK(mode IN ('share','get')), event TEXT NOT NULL, signed TEXT NOT NULL,
 html_hash TEXT NOT NULL, html BLOB NOT NULL, icon_hash TEXT NOT NULL, icon BLOB, size INTEGER NOT NULL, UNIQUE(user,channel,mode,event))`;

export function updateChoice(room:RoomRecord) {
  return {channelKey:room.channelKey,wireKey:room.wireKey,name:room.name,share:room.shareUpdates===true,get:room.getUpdates===true};
}
function roomFor(state:CatalogState,channelKey:string,mode:UpdateMode) {
  if(mode!=='share' && mode!=='get')reject('invalid');
  return carried(state).find(room=>room.channelKey===hexKey(channelKey));
}
function enabled(room:RoomRecord|undefined,mode:UpdateMode) {
  return (mode==='share'?room?.shareUpdates:room?.getUpdates)===true;
}
function signedEvent(artifact:VerifiedNappletArtifact):NostrEvent {
  const {manifest}=artifact;
  return {id:manifest.eventId,pubkey:manifest.pubkey,kind:manifest.kind,created_at:manifest.created_at,
    content:manifest.content,sig:manifest.sig,tags:manifest.tags.map(tag=>[...tag])};
}
async function verifyModern(input:unknown) {
  const event=input as NostrEvent;
  if(!event || event.kind!==35129 || !Array.isArray(event.tags) || JSON.stringify(event).toLowerCase().includes('neighborhood:'))reject('invalid');
  const identifier=event.tags.find(tag=>Array.isArray(tag) && tag[0]==='d')?.[1]??'';
  const manifest=await verifyManifest({kind:35129,pubkey:event.pubkey,identifier,relayHints:[]},event);
  if(manifest.format!=='nip-5d')reject('unsupported');
  return manifest;
}
async function packageFiles(owner:NeighborOwner,artifact:VerifiedNappletArtifact,iconInput:Uint8Array|undefined,hash:HashBytes,readBody?:ReadNativeBody) {
  assertVerifiedArtifact(artifact);
  const event=signedEvent(artifact),manifest=await verifyModern(event);
  const declarations=manifest.tags.filter(tag=>tag[0]==='icon'),icon=verifiedLaunchMetadata(artifact).icon;
  if(declarations.length && !icon)reject('unsupported');
  if((iconInput!==undefined)!==(icon!==undefined) || (iconInput && (!(iconInput instanceof Uint8Array) || !iconInput.byteLength || iconInput.byteLength>maxIconBytes)))reject('invalid');
  const image=iconInput?new Uint8Array(iconInput):null;
  if(icon && (!image || await hash(image)!==icon.hash || classifyResourceBytes(image)!==icon.mime))reject('invalid');
  const native=nativeBodyOf(artifact);
  const bytes=native ? await (readBody??(()=>reject('unsupported')))(owner,native) : artifact.htmlBytes;
  owner.assertActive();
  const verified=await verifyArtifact(manifest,bytes),html=verified.htmlBytes;
  return {eventId:manifest.eventId,signed:JSON.stringify(event),html,htmlHash:verified.htmlHash,image,iconHash:icon?.hash??''};
}
type StoredVersion={event:string;signed:string;html_hash:string;icon_hash:string};
async function checkVersion(row:StoredVersion) {
  const event=JSON.parse(row.signed) as NostrEvent,manifest=await verifyModern(event);
  const icon=manifest.tags.find(tag=>tag[0]==='icon');
  if(manifest.eventId!==row.event || manifest.expectedHtmlHash!==row.html_hash || (icon?.[1]??'')!==row.icon_hash)reject('invalid');
  return {event,manifest,icon};
}
const matchFile=" FROM neighbor_updates WHERE user=? AND channel=? AND mode=? AND (html_hash=? OR icon_hash=?)";
export function createUpdateCatalog(store:WithStore,hash:HashBytes,readBody?:ReadNativeBody) {
  const generations=new Map<string,object>();
  const tag=(user:string,key:string,mode:UpdateMode)=>user+':'+key+':'+mode;
  return {
    revoke(user?:string,channelKey?:string) {
      const prefix=(user??'')+(user?':':'')+(channelKey?channelKey+':':'');
      for(const key of generations.keys())if(key.startsWith(prefix))generations.delete(key);
    },
    lease:(owner:NeighborOwner,channelKey:string,mode:UpdateMode)=>store(owner,false,async s=>{
      if(!enabled(roomFor(s,channelKey,mode),mode))reject('denied');
      const key=tag(owner.user,channelKey,mode),token=generations.get(key)??{};
      generations.set(key,token);
      return ()=>{owner.assertActive();if(generations.get(key)!==token)reject('denied');};
    }),
    choices:(owner:NeighborOwner)=>store(owner,false,async s=>carried(s).map(updateChoice)),
    setChoice:(owner:NeighborOwner,channelKey:string,mode:UpdateMode,value:boolean)=>store(owner,true,async(s,io)=>{
      const room=roomFor(s,channelKey,mode)??reject('not found');
      if(typeof value!=='boolean')reject('invalid');
      if(mode==='share')room.shareUpdates=value;else room.getUpdates=value;
      if(!value){
        generations.delete(tag(owner.user,channelKey,mode));
        await io.run('DELETE FROM neighbor_updates WHERE user=? AND channel=? AND mode=?',owner.user,channelKey,mode);
      }
    }),
    save:(owner:NeighborOwner,channelKey:string,mode:UpdateMode,artifact:VerifiedNappletArtifact,iconBytes?:Uint8Array)=>store(owner,false,async(s,io)=>{
      if(!enabled(roomFor(s,channelKey,mode),mode))reject('denied');
      const pkg=await packageFiles(owner,artifact,iconBytes,hash,readBody);
      const size=pkg.html.length+(pkg.image?.length??0)+utf8Bytes(pkg.signed);
      const added=await io.run(`INSERT OR IGNORE INTO neighbor_updates(user,channel,mode,event,signed,html_hash,html,icon_hash,icon,size)
        VALUES(?,?,?,?,?,?,?,?,?,?)`,owner.user,channelKey,mode,pkg.eventId,pkg.signed,pkg.htmlHash,pkg.html,pkg.iconHash,pkg.image,size);
      if(!added)return;
      // Remove the oldest scoped copies first. No file can outlive its signed manifest.
      const rows=await io.all<{id:number;size:number}>('SELECT id,size FROM neighbor_updates WHERE user=? ORDER BY id DESC',owner.user);
      let total=0;
      const drop=rows.filter((row,index)=>{total+=row.size;return index>=maxPackages || total>maxAccountBytes;});
      if(drop.length)await io.run('DELETE FROM neighbor_updates WHERE user=? AND id IN ('+drop.map(()=>'?').join(',')+')',owner.user,...drop.map(row=>row.id));
    }),
    list:(owner:NeighborOwner,channelKey:string,mode:UpdateMode)=>store(owner,false,async(s,io)=>{
      if(!enabled(roomFor(s,channelKey,mode),mode))return [];
      const rows=await io.all<StoredVersion>('SELECT event,signed,html_hash,icon_hash FROM neighbor_updates WHERE user=? AND channel=? AND mode=? ORDER BY id DESC LIMIT 64',owner.user,channelKey,mode);
      return Promise.all(rows.map(async row=>(await checkVersion(row)).event));
    }),
    hasFile:(owner:NeighborOwner,channelKey:string,digest:string,mode:UpdateMode)=>store(owner,false,async(s,io)=>{
      if(!enabled(roomFor(s,channelKey,mode),mode))return false;
      hexKey(digest);
      const rows=await io.all('SELECT 1'+matchFile+' LIMIT 1',owner.user,channelKey,mode,digest,digest);
      return rows.length===1;
    }),
    file:(owner:NeighborOwner,channelKey:string,digest:string,mode:UpdateMode)=>store(owner,false,async(s,io)=>{
      if(!enabled(roomFor(s,channelKey,mode),mode))return null;
      hexKey(digest);
      const [row]=await io.all<StoredVersion&{body:Uint8Array}>('SELECT event,signed,html_hash,icon_hash,CASE WHEN html_hash=? THEN html ELSE icon END AS body'+
        matchFile+' ORDER BY id DESC LIMIT 1',digest,owner.user,channelKey,mode,digest,digest);
      if(!row)return null;
      const {manifest,icon}=await checkVersion(row);
      if(!(row.body instanceof Uint8Array) || !row.body.byteLength || row.body.byteLength>MAX_HTML_BYTES)reject('invalid');
      const bytes=new Uint8Array(row.body);
      if(row.html_hash===digest){await verifyArtifact(manifest,bytes);}
      else if(!icon || bytes.length>maxIconBytes || await hash(bytes)!==digest || classifyResourceBytes(bytes)!==icon[2])reject('invalid');
      return bytes;
    }),
  };
}
