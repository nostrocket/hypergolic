import assert from 'node:assert/strict';
import {createHash,randomBytes} from 'node:crypto';
import test,{type TestContext} from 'node:test';
import {createNeighborCatalog} from '../../src/neighbor/catalog.ts';
import {openCatalogStorage} from '../../src/neighbor/catalog-storage.ts';
import {defaultOffer} from '../../src/neighbor/catalog-types.ts';
import {createNeighborUploads,type NeighborUpload} from '../../src/neighbor/upload.ts';
import {captureUploadResult,parseUploadRequest,uploadInfo} from '../../src/uploads/upload-contract.ts';
import {DiskSQLite,registration} from '../storage/harness.ts';

const hash=(v:string|Uint8Array)=>createHash('sha256').update(v).digest('hex');
const random=()=>randomBytes(32).toString('hex');
async function fixture(t:TestContext){
  const disk=new DiskSQLite(),c=createNeighborCatalog(await openCatalogStorage(disk,'ios',random),async v=>hash(v),random,[],async bytes=>hash(bytes));
  t.after(async()=>{await c.close();disk.cleanup();});
  const owner=registration(), origin={...owner,instanceId:'desk',sessionId:'upload',epoch:1,generation:'one',version:random()};
  const room=await c.create(owner,{name:'Club',autoAccept:true}),route=await c.resolve(owner,room.address);
  for(const key of ['A','B','C']){
    await c.setLink(owner,key,'proximity',key,{session:key});
    await c.receiveChannels(owner,key,key,[{wireKey:route.wireKey,offer:{...defaultOffer(),blobWrite:key!=='C'}}]);
  }
  return {c,owner,origin,room,route};
}
test('explicit private rail validates exact address, hash-only receipt, requested rail and grant-conditioned info',()=>{
  const dest='neighborhood://'+random();
  const request=(header:object)=>({type:'upload.upload', id:'file', request:{...header,data:new ArrayBuffer(0)}});
  const parsed=parseUploadRequest(request({rail:'blossom-neighborhood',destination:dest}));
  assert.ok(parsed.type==='upload.upload' && parsed.request.destination===dest);
  for(const header of [{destination:dest},{rail:'blossom',destination:dest},{rail:'blossom-neighborhood'},
    {rail:'blossom-neighborhood',destination:'https://example.org'},{rail:'blossom-neighborhood',destination:dest+'/extra'}]){
    assert.throws(()=>parseUploadRequest(request(header)));
  }
  const digest=random(), result={ok:true,uploadId:'one',status:'complete',rail:'blossom-neighborhood',sha256:digest,
    size:5,mimeType:'text/plain',url:'blossom:sha256:'+digest};
  assert.deepEqual(captureUploadResult(result,'one','blossom-neighborhood'),result);
  for(const url of [dest,'https://example.org/'+digest+'.txt','blossom:sha256:'+random()]){
    assert.throws(()=>captureUploadResult({...result,url},'one'));
  }
  assert.throws(()=>captureUploadResult(result,'one','blossom'));
  assert.ok(uploadInfo(true).rails.some(row=>row.rail==='blossom-neighborhood'));
  assert.ok(!uploadInfo().rails.some(row=>row.rail==='blossom-neighborhood'));
});
test('approved direct and group uploads use only consenting carriers, require receipt, and preserve per-address provenance',async t=>{
  const {c,origin,owner,room,route}=await fixture(t), deliveries:string[]=[],acks:number[]=[];
  let claims=0,granted=true,confirm=true;
  const port=createNeighborUploads(async()=>c,(o,peerKey,session)=>({owner:o,peerKey,session,ephemeral:false}),
    async(_catalog,peer,{wireKey:wire,scope},digest,bytes,{progress,check:active})=>{
      active();assert.equal(wire,route.wireKey);assert.equal(hash(bytes),digest);
      deliveries.push(scope+'-'+peer.peerKey);progress(bytes.length);
      if(!confirm)throw Error('No commit receipt');
    },()=>{if(!granted)throw Error('revoked');});
  const bytes=new Uint8Array([1,3,5]), digest=hash(bytes);
  const base:NeighborUpload={origin,destination:room.address,bytes,digest,assertActive(){},claim(){claims++;return true;},progress(n){acks.push(n);}};
  const [a,,cPeer]=await c.peers(owner,room.id);
  assert.ok(a.address && cPeer.address);
  const watch=await port.review({...base,destination:a.address},()=>assert.fail('Unexpected revocation'));
  assert.equal(watch.label,'A · Club');watch.stop();
  await port.put({...base,destination:a.address});
  assert.deepEqual(deliveries,['peer-A']);assert.deepEqual(acks,[3]);
  assert.equal(await c.content.getBlob(owner,route,digest),null);
  assert.deepEqual(await c.content.getBlob(owner,{channelKey:route.channelKey,peerKey:'A'},digest),bytes);
  await port.put(base);
  assert.deepEqual(deliveries,['peer-A','neighborhood-A','neighborhood-B']);
  assert.deepEqual(await c.content.getBlob(owner,route,digest),bytes);
  await assert.rejects(port.put({...base,destination:cPeer.address}));assert.equal(claims,2);
  granted=false;
  await assert.rejects(port.put(base),/revoked/);assert.equal(claims,2);
  granted=true;
  await assert.rejects(port.put({...base,origin:{...origin,appId:'other'}}));assert.equal(claims,2);
  confirm=false;await assert.rejects(port.put(base),/outcome unknown/);
  const done=new Promise<void>((resolve,reject)=>{
    void port.review(base,resolve).then(async lease=>{await c.leave(owner,room.id);t.after(lease.stop);}).catch(reject);
  });
  await done;await assert.rejects(port.put(base));assert.equal(claims,3);
});
