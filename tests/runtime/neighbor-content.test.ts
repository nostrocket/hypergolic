import test,{type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomBytes} from 'node:crypto';
import {finalizeEvent, type NostrEvent} from 'nostr-tools/pure';
import {DiskSQLite,hex,registration} from '../storage/harness.ts';
import {createNeighborCatalog} from '../../src/neighbor/catalog.ts';
import {NEIGHBOR_DATABASE,openCatalogStorage} from '../../src/neighbor/catalog-storage.ts';
import {defaultOffer} from '../../src/neighbor/catalog-types.ts';

const scope=registration(), stranger={...scope,user:hex(88)}, source={peerKey:'friend',session:'active'};
const sha=(input:string|Uint8Array)=>createHash('sha256').update(input).digest('hex');
const random=()=>randomBytes(32).toString('hex');
const signed=(content:string):NostrEvent=>JSON.parse(JSON.stringify(finalizeEvent({kind:1,created_at:123,content,tags:[]},new Uint8Array(32).fill(3))));
async function setup(t:TestContext) {
  const disk=new DiskSQLite();t.after(()=>disk.cleanup());
  const open=async()=>createNeighborCatalog(await openCatalogStorage(disk,'ios',random),async v=>sha(v),random,[],async v=>sha(v));
  const catalog=await open();
  await catalog.setLink(scope,source.peerKey,'proximity','Opponent',{session:source.session});
  const [near]=await catalog.list(scope);
  const group=await catalog.resolve(scope,near.address);
  const [peer]=await catalog.peers(scope,near.id);
  const direct=await catalog.resolve(scope,peer.address);
  return {catalog,open,disk,group,direct,near};
}

test('store verifies signed inputs and disjoins each channel, direct address and account',async t=>{
  const {catalog,open,disk,group,direct}=await setup(t), content=catalog.content;
  const secret=await catalog.create(scope,{name:'Family'}), otherRoom=await catalog.resolve(scope,secret.address);
  const bell=signed('bell'), personal=signed('one peer');
  assert.equal(await content.putEvent(scope,group,bell,source),true);
  assert.equal(await content.putEvent(scope,group,bell),false);
  assert.deepEqual((await content.query(scope,group,[{}])).map(e=>e.id),[bell.id]);
  assert.deepEqual(await content.query(scope,direct,[{}]),[]);
  assert.deepEqual(await content.query(scope,otherRoom,[{}]),[]);
  assert.equal(await content.putEvent(scope,otherRoom,bell),true);
  assert.deepEqual((await content.query(scope,otherRoom,[{}])).map(e=>e.id),[bell.id]);
  assert.equal(await content.putEvent(scope,direct,personal),true);
  assert.deepEqual((await content.query(scope,group,[{}])).map(e=>e.id),[bell.id]);
  await assert.rejects(content.query(stranger,otherRoom,[{}]),/not found/);
  await assert.rejects(content.putEvent(scope,group,{...bell,content:'changed'}),/invalid/);
  await assert.rejects(content.putEvent(scope,group,signed('neighborhood://forbidden')),/invalid/);
  await assert.rejects(content.putEvent(scope,group,bell,{...source,session:'stale'}),/denied/);
  const db=disk.raw(NEIGHBOR_DATABASE);
  assert.equal(db.prepare('SELECT count(*) AS n FROM neighbor_origins').get()?.n,4);
  await catalog.close();
  const restored=await open();
  assert.equal((await restored.content.query(scope,otherRoom,[{}]))[0].id,bell.id);
  await restored.leave(scope,secret.id);
  await assert.rejects(restored.content.query(scope,otherRoom,[{}]),/not found/);
  assert.equal(db.prepare('SELECT count(*) AS n FROM neighbor_objects WHERE channel=?').get(otherRoom.channelKey)?.n,0);
  await restored.clearAccount(scope);
  assert.equal(db.prepare('SELECT count(*) AS n FROM neighbor_origins').get()?.n,0);
  await restored.close();
});

test('blob bytes are rehashed on write and read, including local-only explicitly offered data',async t=>{
  const {catalog,group,direct,disk,near}=await setup(t), content=catalog.content;
  const bytes=new Uint8Array([0,1,2,3,255]), digest=sha(bytes);
  await assert.rejects(content.putBlob(scope,group,hex(33),bytes,source),/invalid/);
  assert.equal(await content.putBlob(scope,group,digest,bytes,source),true);
  assert.deepEqual(await content.getBlob(scope,group,digest),bytes);
  assert.equal(await content.getBlob(scope,direct,digest),null);
  let calls=0;
  assert.equal(await content.getOfferedBlob(scope,group,hex(66),source,async()=>{calls++;return bytes;}),null);
  assert.equal(calls,0);
  const accountData=signed('user-owned event'), shared=signed('shared');
  const room=await catalog.create(scope,{name:'Friends',autoAccept:true}), target=await catalog.resolve(scope,room.address);
  await catalog.receiveChannels(scope,source.peerKey,source.session,[{wireKey:target.wireKey,offer:defaultOffer()}]);
  await content.putEvent(scope,target,shared);
  await assert.rejects(content.putBlob(scope,target,digest,bytes,source),/denied/);
  await assert.rejects(content.getOfferedBlob(scope,target,digest,source),/denied/);
  const readOwn=async()=>{calls++;return [accountData];};
  assert.deepEqual((await content.queryOffered(scope,target,[{}],source,readOwn)).map(e=>e.id),[shared.id]);
  assert.equal(calls,0);
  await catalog.setOffer(scope,room.id,{...defaultOffer(),blobRead:true,blobOwn:true,relayOwn:true});
  const ids=(await content.queryOffered(scope,target,[{}],source,readOwn)).map(e=>e.id);
  assert.deepEqual(ids.sort(),[shared.id,accountData.id].sort());assert.equal(calls,1);
  assert.deepEqual(await content.getOfferedBlob(scope,target,digest,source,async()=>bytes),bytes);
  await assert.rejects(content.getOfferedBlob(scope,target,hex(66),source,async()=>bytes),/invalid/);
  const db=disk.raw(NEIGHBOR_DATABASE);
  db.prepare("UPDATE neighbor_objects SET body=? WHERE kind='blob' AND digest=?").run(new Uint8Array([3,2,1]),digest);
  await assert.rejects(content.getBlob(scope,group,digest),/invalid/);
  await catalog.mute(scope,near.id,accountData.pubkey,true);
  await assert.rejects(content.putEvent(scope,group,accountData,source),/denied/);
  await catalog.close();
});

test('teardown after account transition retires only the specified path and direct messages never fan out',async t=>{
  const {catalog,near}=await setup(t);
  await catalog.setLink(scope,'second','proximity',undefined,{session:'elsewhere'});
  assert.deepEqual(await catalog.forwardPeers(scope,source.peerKey,source.session,'nearby',true),[]);
  assert.deepEqual(await catalog.forwardPeers(scope,source.peerKey,source.session,'nearby',false),[{peerKey:'second',session:'elsewhere'}]);
  await catalog.setLink(scope,source.peerKey,'proximity',undefined,{session:'replacement'});
  await catalog.retireLink(scope.user,source.peerKey,source.session);
  assert.equal((await catalog.peers(scope,near.id)).length,2);
  await catalog.retireLink(scope.user,source.peerKey,'replacement');
  assert.equal((await catalog.peers(scope,near.id)).length,1);
  await catalog.close();
});
