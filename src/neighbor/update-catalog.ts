import type {NostrEvent} from 'nostr-tools/pure';
import type {NativePublishedBody} from '../napplets/native-published-body.ts';
import {assertVerifiedArtifact,nativeBodyOf,verifyArtifact,MAX_HTML_BYTES,type VerifiedNappletArtifact} from '../napplets/verified-artifact.ts';
import {verifiedLaunchMetadata} from '../napplets/verified-launch-metadata.ts';
import {classifyResourceBytes} from '../resources/resource-mime.ts';
import type {Access} from '../storage/connection.ts';
import {utf8Bytes} from '../storage/codec.ts';
import type {HashBytes} from './catalog-content.ts';
import {carried} from './catalog-view.ts';
import {isNewerPublication} from '../napplets/published-identity.ts';
import {updateSlot,verifyUpdateManifest} from './update-manifest.ts';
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
async function packageFiles(owner:NeighborOwner,artifact:VerifiedNappletArtifact,iconInput:Uint8Array|undefined,hash:HashBytes,readBody?:ReadNativeBody) {
  assertVerifiedArtifact(artifact);
  const event=signedEvent(artifact),manifest=await verifyUpdateManifest(event);
  const declarations=manifest.tags.filter(tag=>tag[0]==='icon'),icon=verifiedLaunchMetadata(artifact).icon;
  if(declarations.length && !icon)reject('unsupported');
  if((iconInput!==undefined)!==(icon!==undefined) || (iconInput && (!(iconInput instanceof Uint8Array) || !iconInput.byteLength || iconInput.byteLength>maxIconBytes)))reject('invalid');
  const image=iconInput?new Uint8Array(iconInput):null;
  if(icon && (!image || await hash(image)!==icon.hash || classifyResourceBytes(image)!==icon.mime))reject('invalid');
  const native=nativeBodyOf(artifact);
  const bytes=native ? await (readBody??(()=>reject('unsupported')))(owner,native) : artifact.htmlBytes;
  owner.assertActive();
  const verified=await verifyArtifact(manifest,bytes),html=verified.htmlBytes;
  return {event,signed:JSON.stringify(event),html,htmlHash:verified.htmlHash,image,iconHash:icon?.hash??''};
}
type StoredVersion={id:number;event:string;signed:string;html_hash:string;icon_hash:string};

// Existing databases can hold several signed events for a slot. Read their slot
// fields from the stored manifests and keep file probes on the SQLite side.
const scopedVersions=`WITH versions AS (
  SELECT id,event,html_hash,icon_hash,json_extract(signed,'$.created_at') AS created_at,
    json_extract(signed,'$.pubkey') AS publisher,json_extract(signed,'$.kind') AS kind,
    coalesce((SELECT json_extract(value,'$[1]') FROM json_each(signed,'$.tags')
      WHERE json_extract(value,'$[0]')='d' LIMIT 1),'') AS identifier
  FROM neighbor_updates WHERE user=? AND channel=? AND mode=? ORDER BY id DESC LIMIT ${maxPackages}
)`;
const currentVersions=`${scopedVersions}, ranked AS (
  SELECT id,html_hash,icon_hash,row_number() OVER (
    PARTITION BY publisher,kind,identifier ORDER BY created_at DESC,event
  ) AS rank FROM versions
)`;
const currentRows=`${currentVersions}
  SELECT packages.id,packages.event,packages.signed,packages.html_hash,packages.icon_hash
  FROM ranked JOIN neighbor_updates AS packages USING(id) WHERE ranked.rank=1`;
const matchesDigest='(ranked.html_hash=? OR ranked.icon_hash=?)';

async function checkVersion(row:StoredVersion) {
  const event=JSON.parse(row.signed) as NostrEvent,manifest=await verifyUpdateManifest(event);
  const icon=manifest.tags.find(tag=>tag[0]==='icon');
  if(manifest.eventId!==row.event || manifest.expectedHtmlHash!==row.html_hash || (icon?.[1]??'')!==row.icon_hash)reject('invalid');
  return {event,manifest,icon};
}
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
      const slot=updateSlot(pkg.event)??reject('invalid');
      const versions=await io.all<{id:number;event:string;created_at:number}>(`${scopedVersions}
        SELECT id,event,created_at FROM versions WHERE publisher=? AND kind=? AND identifier=?
        ORDER BY created_at DESC,event`,owner.user,channelKey,mode,slot.pubkey,slot.kind,slot.identifier);
      const [current]=versions;
      if (current && !isNewerPublication(pkg.event,{id:current.event,created_at:current.created_at})) {
        return current.event===pkg.event.id?'current':'superseded';
      }
      const size=pkg.html.length+(pkg.image?.length??0)+utf8Bytes(pkg.signed);
      await io.run(`INSERT INTO neighbor_updates(user,channel,mode,event,signed,html_hash,html,icon_hash,icon,size)
        VALUES(?,?,?,?,?,?,?,?,?,?)`,owner.user,channelKey,mode,pkg.event.id,pkg.signed,pkg.htmlHash,pkg.html,pkg.iconHash,pkg.image,size);
      if (versions.length) await io.run('DELETE FROM neighbor_updates WHERE user=? AND id IN ('+versions.map(()=>'?').join(',')+')',
        owner.user,...versions.map(row=>row.id));
      // Remove the oldest scoped copies first. No file can outlive its signed manifest.
      const rows=await io.all<{id:number;size:number}>('SELECT id,size FROM neighbor_updates WHERE user=? ORDER BY id DESC',owner.user);
      let total=0;
      const drop=rows.filter((row,index)=>{total+=row.size;return index>=maxPackages || total>maxAccountBytes;});
      if(drop.length)await io.run('DELETE FROM neighbor_updates WHERE user=? AND id IN ('+drop.map(()=>'?').join(',')+')',owner.user,...drop.map(row=>row.id));
      return 'saved';
    }),
    list:(owner:NeighborOwner,channelKey:string,mode:UpdateMode)=>store(owner,false,async(s,io)=>{
      if(!enabled(roomFor(s,channelKey,mode),mode))return [];
      const versions=await io.all<StoredVersion>(currentRows+' ORDER BY packages.id DESC',owner.user,channelKey,mode);
      return Promise.all(versions.map(async version=>(await checkVersion(version)).event));
    }),
    hasFile:(owner:NeighborOwner,channelKey:string,digest:string,mode:UpdateMode)=>store(owner,false,async(s,io)=>{
      if(!enabled(roomFor(s,channelKey,mode),mode))return false;
      hexKey(digest);
      const hit=await io.all(`${currentVersions} SELECT 1 FROM ranked WHERE rank=1 AND ${matchesDigest} LIMIT 1`,
        owner.user,channelKey,mode,digest,digest);
      return hit.length!==0;
    }),
    file:(owner:NeighborOwner,channelKey:string,digest:string,mode:UpdateMode)=>store(owner,false,async(s,io)=>{
      if(!enabled(roomFor(s,channelKey,mode),mode))return null;
      hexKey(digest);
      const [version]=await io.all<StoredVersion>(`${currentRows} AND ${matchesDigest} ORDER BY packages.id DESC LIMIT 1`,
        owner.user,channelKey,mode,digest,digest);
      if(!version)return null;
      const {manifest,icon}=await checkVersion(version);
      const html=version.html_hash===digest;
      const [row]=await io.all<{body:Uint8Array}>(`SELECT ${html?'html':'icon'} AS body FROM neighbor_updates WHERE id=?`,version.id);
      if(!(row?.body instanceof Uint8Array) || !row.body.byteLength || row.body.byteLength>MAX_HTML_BYTES)reject('invalid');
      const bytes=new Uint8Array(row.body);
      if(html){await verifyArtifact(manifest,bytes);}
      else if(!icon || bytes.length>maxIconBytes || await hash(bytes)!==digest || classifyResourceBytes(bytes)!==icon[2])reject('invalid');
      return bytes;
    }),
  };
}
