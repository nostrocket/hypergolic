import {selectQueryEvents, verifyQueryEvent} from '../network/relay-query-contract.ts';
import {PUBLISHED_ARTIFACT_CACHE_DATABASE} from '../napplets/published-artifact-cache.ts';
import {snapshotEventId} from '../napplets/published-identity.ts';
import {MAX_HTML_BYTES, MAX_MANIFEST_BYTES, verifyArtifact, verifyManifest} from '../napplets/verified-artifact.ts';
import type {SQLiteModule} from '../storage/sqlite.ts';
import {hexKey} from './catalog-types.ts';
import type {ConnectedPeer} from './control.ts';
import type {OwnContent} from './peer-content-service.ts';

type Row = {row_id:number; identifier:string; event_id:string; signed_event:string};
const table='verified_published_artifacts';
/** The Own offer can disclose this account's retained public publications. Private app
 * documents, other rooms, and cached publications by other authors have no lookup path. */
export function ownedPublicArtifacts(sqlite:SQLiteModule):Required<OwnContent> {
  async function read<T>(peer:ConnectedPeer, empty:T, action:(rows:Row[], readBody:(id:number)=>Promise<Uint8Array|null>)=>Promise<T>, digest='') {
    const {owner}=peer;
    owner.assertActive();
    const db=await sqlite.openDatabaseAsync(PUBLISHED_ARTIFACT_CACHE_DATABASE,{useNewConnection:true,enableChangeListener:false});
    try {
      await db.execAsync('PRAGMA query_only=ON');
      const found=await db.getAllAsync<{name:string}>("SELECT name FROM sqlite_schema WHERE type='table' AND name=?",table);
      if(!found.length)return empty;
      const user=hexKey(owner.user);
      const rows=await db.getAllAsync<Row>(`SELECT row_id,identifier,event_id,signed_event FROM verified_published_artifacts
        WHERE user=? AND publisher=? AND length(CAST(signed_event AS BLOB))<=? AND instr(signed_event,?)>0
        ORDER BY row_id DESC LIMIT 64`,user,user,MAX_MANIFEST_BYTES,digest);
      owner.assertActive();
      const result=await action(rows,async id=>{
        owner.assertActive();
        const [row]=await db.getAllAsync<{html:Uint8Array}>(`SELECT html FROM verified_published_artifacts
          WHERE row_id=? AND user=? AND publisher=? AND typeof(html)='blob' AND length(html) BETWEEN 1 AND ?`,id,user,user,MAX_HTML_BYTES);
        owner.assertActive();
        return row?.html??null;
      });
      owner.assertActive();
      return result;
    } finally {await db.closeAsync();}
  }
  async function publication(peer:ConnectedPeer,row:Row) {
    const pubkey=peer.owner.user, event=JSON.parse(row.signed_event) as unknown;
    const coordinate=snapshotEventId(row.identifier)
      ? {kind:5129 as const,pubkey,eventId:row.event_id}
      : {kind:35129 as const,pubkey,identifier:row.identifier,relayHints:[]};
    const manifest=await verifyManifest(coordinate,event);
    if(manifest.id!==row.event_id || manifest.pubkey!==pubkey)throw Error('invalid');
    return {event,manifest};
  }
  return {
    events:(peer,filters)=>read(peer,[],async rows=>{
      const signed=await Promise.all(rows.map(async row=>{
        try {return [verifyQueryEvent((await publication(peer,row)).event,filters)];}
        catch {return [];}
      }));
      return selectQueryEvents(signed.flat(),filters).map(row=>row.event);
    }),
    blob:(peer,digest)=>read<Uint8Array|null>(peer,null,async (rows,body)=>{
      for(const row of rows) {
        const valid=await publication(peer,row).catch(()=>null);
        if(valid?.manifest.expectedHtmlHash!==digest)continue;
        const bytes=await body(row.row_id);
        if(!bytes)continue;
        const artifact=await verifyArtifact(valid.manifest,bytes).catch(()=>null);
        if(artifact?.htmlHash===digest)return new Uint8Array(artifact.htmlBytes);
      }
      return null;
    },hexKey(digest)),
  };
}
