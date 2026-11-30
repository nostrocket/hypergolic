import type {NativePublishedBody, NativePublishedBodyPort} from '../napplets/native-published-body.ts';
import {MAX_HTML_BYTES} from '../napplets/artifact-limits.ts';
import type {SQLiteModule} from '../storage/ports.ts';
import {NEIGHBOR_DATABASE} from './catalog-storage.ts';
import {reject,type NeighborOwner} from './catalog-types.ts';

/** Read only the retained and account-bound native body. The caller verifies the signed hash and HTML. */
export function readUpdateBody(sqlite:SQLiteModule, port:()=>Pick<NativePublishedBodyPort,'publishedBodyDatabase'>) {
  return async(owner:NeighborOwner,body:NativePublishedBody)=>{
    owner.assertActive();
    if(body.byteLength<1 || body.byteLength>MAX_HTML_BYTES)reject('invalid');
    const retained=body.retain();
    try {
      const path=await port().publishedBodyDatabase(retained.token,owner.user,retained.byteLength);
      owner.assertActive();
      const db=await sqlite.openDatabaseAsync(NEIGHBOR_DATABASE,{useNewConnection:true,enableChangeListener:false});
      try {
        await db.execAsync('PRAGMA query_only=ON');
        await db.runAsync('ATTACH DATABASE ? AS update_body',path);
        const [row]=await db.getAllAsync<{body:Uint8Array}>("SELECT body FROM update_body.payload WHERE id=1 AND typeof(body)='blob' AND length(body)=?",retained.byteLength);
        owner.assertActive();
        if(!(row?.body instanceof Uint8Array))reject('invalid');
        return row.body;
      } finally {await db.closeAsync();}
    } finally {retained.dispose();}
  };
}
