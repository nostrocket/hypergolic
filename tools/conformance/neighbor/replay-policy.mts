import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash, randomBytes} from 'node:crypto';
import {finalizeEvent,type NostrEvent} from 'nostr-tools/pure';
import {DiskSQLite,registration} from '../../../tests/storage/harness.ts';
import {createNeighborCatalog} from '../../../src/neighbor/catalog.ts';
import {defaultOffer, NeighborError} from '../../../src/neighbor/catalog-types.ts';
import {openCatalogStorage} from '../../../src/neighbor/catalog-storage.ts';
import {verifyManifest,verifyArtifact} from '../../../src/napplets/verified-artifact.ts';

type Vector=Record<'file'|'r'|'w'|'o'|'s'|'g'|'read'|'write'|'own'|'share'|'get',boolean>;
const cases:Vector[]=JSON.parse(readFileSync(0,'utf8'));
const hash=(bytes:string|Uint8Array)=>createHash('sha256').update(bytes).digest('hex');
const random=()=>randomBytes(32).toString('hex');
const key=new Uint8Array(32).fill(7);
const event=(n:number):NostrEvent=>JSON.parse(JSON.stringify(finalizeEvent({kind:1,created_at:n,content:'Message '+n,tags:[]},key)));
const html=new TextEncoder().encode('<!doctype html><html><head><title>Desk</title></head><body>Desk</body></html>');
const slot='desk';
const manifest=finalizeEvent({kind:35129,created_at:500,content:'Desk',tags:[['d',slot],['x',hash(html)]]},key);
const pkg=await verifyArtifact(await verifyManifest({kind:35129,identifier:slot,pubkey:manifest.pubkey,relayHints:[]},manifest),html);
const disk=new DiskSQLite(),owner=registration();
async function result(action:()=>Promise<boolean>) {
  try {return await action();}
  catch (error) {assert.ok(error instanceof NeighborError && error.code==='denied',String(error));return false;}
}
try {
  const catalog=createNeighborCatalog(await openCatalogStorage(disk,'android',random),async v=>hash(v),random,[],async v=>hash(v));
  try {
    const room=await catalog.create(owner,{name:'Study',autoAccept:true}),route=await catalog.resolve(owner,room.address);
    const peer={peerKey:random(),session:'authenticated'};
    await catalog.setLink(owner,peer.peerKey,'proximity','Peer',{session:peer.session});
    await catalog.receiveChannels(owner,peer.peerKey,peer.session,[{wireKey:route.wireKey,offer:defaultOffer()}]);
    const own=event(2),local=event(1),localBlob=Uint8Array.of(1),ownBlob=Uint8Array.of(2);
    await catalog.content.putEvent(owner,route,local);
    await catalog.content.putBlob(owner,route,hash(localBlob),localBlob);
    for (const [i,v] of cases.entries()) {
      const flags=v.file ? {blobRead:v.r,blobWrite:v.w,blobOwn:v.o} : {relayRead:v.r,relayWrite:v.w,relayOwn:v.o};
      await catalog.setOffer(owner,room.id,{...defaultOffer(),...flags});
      const seeEvent=(item:ReturnType<typeof event>)=>result(async()=>(
        await catalog.content.queryOffered(owner,route,[{ids:[item.id]}],peer,async()=>[own])).some(e=>e.id===item.id));
      const seeBlob=(bytes:Uint8Array)=>result(async()=>!!await catalog.content.getOfferedBlob(owner,route,hash(bytes),peer,async()=>ownBlob));
      const write=()=>result(async()=>{
        if (!v.file) return catalog.content.putEvent(owner,route,event(10+i),peer);
        const bytes=Uint8Array.of(10+i);
        return catalog.content.putBlob(owner,route,hash(bytes),bytes,peer);
      });
      assert.equal(await (v.file?seeBlob(localBlob):seeEvent(local)),v.read,JSON.stringify(v));
      assert.equal(await (v.file?seeBlob(ownBlob):seeEvent(own)),v.own,JSON.stringify(v));
      assert.equal(await write(),v.write,JSON.stringify(v));
      await catalog.updates.setChoice(owner,route.channelKey,'share',v.s);
      await catalog.updates.setChoice(owner,route.channelKey,'get',v.g);
      for (const direction of ['share','get'] as const) {
        const saved=await result(async()=>{await catalog.updates.save(owner,route.channelKey,direction,pkg);return true;});
        assert.equal(saved,v[direction],JSON.stringify(v));
        assert.equal(!!await catalog.updates.file(owner,route.channelKey,hash(html),direction),v[direction]);
      }
    }
    assert.equal(cases.length,64);
    console.log(cases.length+' Lean offer and update-choice cases matched peer reads, writes and signed-version storage.');
  } finally {await catalog.close();}
} finally {disk.cleanup();}
