import assert from 'node:assert/strict';
import {createHash, randomBytes} from 'node:crypto';
import test, {type TestContext} from 'node:test';
import {createNeighborCatalog} from '../../src/neighbor/catalog.ts';
import {openCatalogStorage} from '../../src/neighbor/catalog-storage.ts';
import {defaultOffer} from '../../src/neighbor/catalog-types.ts';
import {createPeerContent} from '../../src/neighbor/peer-content-client.ts';
import type {ApprovalOrigin} from '../../src/security/approval-service.ts';
import {chunkBytes, type Message} from '../../src/neighbor/peer-content-rpc.ts';
import {createNeighborUploads} from '../../src/neighbor/upload.ts';
import {createNativeUploadPort, type UploadModule} from '../../src/uploads/upload-port.ts';
import {UploadService, type UploadResult} from '../../src/uploads/upload-service.ts';
import {captureUploadResult} from '../../src/uploads/upload-contract.ts';
import {DiskSQLite, registration} from '../storage/harness.ts';

const sha = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex');
const random = () => randomBytes(32).toString('hex');
const packetId = () => randomBytes(16).toString('hex');
const offer = {...defaultOffer(), blobWrite:true};
const name = 'Reading group';
const bytes = new Uint8Array(chunkBytes + 115).fill(79);
const digest = sha(bytes);
const noOtherRail = () => assert.fail('A neighborhood upload cannot use a public upload port');
type Platform = 'android' | 'ios';
type Delay = 'commit' | 'first-chunk';

async function side(t: TestContext, platform: Platform, remote: string, user: string) {
  const disk = new DiskSQLite();
  const catalog = createNeighborCatalog(await openCatalogStorage(disk, platform, random),
    async value => sha(value), random, [], async value => sha(value));
  t.after(async () => {try {await catalog.close();} finally {disk.cleanup();}});
  const owner = registration({user}), peer = {owner,peerKey:remote,session:'link-'+remote,ephemeral:false};
  await catalog.setLink(owner,remote,'proximity','Peer',{session:peer.session});
  const room = await catalog.create(owner,{name,autoAccept:true});
  await catalog.setOffer(owner,room.id,offer);
  const group = await catalog.resolve(owner,room.address);
  const advertise = (allowsUpload: boolean | null) => catalog.receiveChannels(owner,remote,peer.session,
    allowsUpload === null ? [] : [{wireKey:group.wireKey,offer:{...offer,blobWrite:allowsUpload}}]);
  await advertise(true);
  const [addressedPeer] = await catalog.peers(owner,room.id);
  assert.ok(addressedPeer?.address);
  return {catalog,owner,peer,room,group,address:addressedPeer.address,advertise};
}

function uploadModule(destination: string, origin: ApprovalOrigin) {
  const uploadId = 'controlled-upload', finals:UploadResult[] = [], progress:number[] = [];
  let live = true, approved = false, taken = false, claimed = false;
  const active = (token:string) => live && token === 'pending-upload';
  const module:UploadModule = {
    takeUpload(token) {
      if (!active(token) || taken) return null;
      taken = true;
      return JSON.stringify({registration:{user:origin.user,publisher:origin.publisher,appId:origin.appId,
        version:origin.version,instanceId:origin.instanceId,generation:origin.generation,sessionId:origin.sessionId,
        epoch:origin.epoch,fixture:'published',domains:['neighbor','upload']},
      request:JSON.stringify({rail:'blossom-neighborhood',destination}),uploadId,review:{
        purpose:'blossom-upload',identity:origin.user,destination,sha256:digest,size:bytes.length,
        mimeType:'application/octet-stream',metadataPolicy:'attachment-unchanged',
      }});
    },
    isUploadLive:active,
    mayReviewUpload:token=>active(token)&&taken&&!approved,
    readUploadPreview(token,offset) {assert.ok(active(token));return Buffer.from(bytes.subarray(offset)).toString('base64');},
    approveUpload(token){if(!active(token)||approved)return false;return approved=true;},
    isUploadApproved:token=>active(token)&&approved,
    claimNeighborUpload(token){if(!active(token)||!approved||claimed)return false;return claimed=true;},
    neighborUploadProgress(token,sent){assert.ok(active(token)&&claimed);progress.push(sent);},
    claimUploadSigning:noOtherRail,
    putUpload:noOtherRail,
    wasUploadDispatched:token=>token==='pending-upload'&&claimed,
    cancelUpload(token){if(active(token))live=false;},
    finishUpload(token,result) {
      if (!active(token)) return;
      finals.push(captureUploadResult(JSON.parse(result),uploadId,'blossom-neighborhood'));
      live=false;
    },
  };
  return {module, finals, progress, uploadId};
}

async function fixture(t:TestContext, platform:Platform, delay:Delay, group=false) {
  const left = await side(t,platform,'right','a'.repeat(64));
  const right = await side(t,platform,'left','b'.repeat(64));
  assert.equal(left.group.wireKey,right.group.wireKey);
  const queued = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const packets:string[] = [];
  const sender = createPeerContent(async (_session, packet) => {
    packets.push(String(packet.op));
    await receiver.receivePeerContent(right.catalog,right.peer,packet);
  },packetId,async value=>sha(value));
  const pause = (packet:Message) => delay === 'commit' ? packet.done === true : packet.offset === chunkBytes;
  const receiver = createPeerContent(async (_session, packet) => {
    if (packet.ok === true && pause(packet)) {queued.resolve();await release.promise;}
    await sender.receivePeerContent(left.catalog,left.peer,packet);
  },packetId,async value=>sha(value));
  t.after(()=>{
    release.resolve();
    sender.closePeerContent(left.peer.session);
    receiver.closePeerContent(right.peer.session);
  });
  const origin={...left.owner,generation:'doc-original',sessionId:'upload-source',epoch:1};
  let generation=origin.generation, granted=true;
  const native=uploadModule(group?left.room.address:left.address,origin);
  const verifyGrant=(value:ApprovalOrigin)=>{
    assert.equal(value.generation,generation,'exact mounted source is required');
    assert.ok(granted,'neighbor grant is required');
  };
  const upload = new UploadService(createNativeUploadPort(native.module),{assertActive(){}},{
    neighbor:createNeighborUploads(async()=>left.catalog,(owner,peerKey,session)=>({...left.peer,owner,peerKey,session}),
      sender.uploadBlob,verifyGrant),
    sha256:async value=>sha(value),nowSeconds:()=>0,sign:noOtherRail,
  });
  upload.foreground();
  upload.focus(origin.sessionId);
  const reviewed = Promise.withResolvers<string>();
  const unsubscribe = upload.subscribe(() => {
    const current=upload.getSnapshot().current;
    if (current?.previewReady) reviewed.resolve(current.id);
  });
  t.after(()=>{unsubscribe();upload.background();});
  assert.equal(upload.enqueue('pending-upload',origin),true);
  const reviewId = await reviewed.promise;
  const result = upload.approve(reviewId);
  const originalLeft = group ? left.group : {channelKey:left.group.channelKey,peerKey:left.peer.peerKey};
  const originalRight = group ? right.group : {channelKey:right.group.channelKey,peerKey:right.peer.peerKey};
  return {left,right,native,upload,queued:queued.promise,release:release.resolve,result,packets,
    leftBlob:()=>left.catalog.content.getBlob(left.owner,originalLeft,digest),
    rightBlob:()=>right.catalog.content.getBlob(right.owner,originalRight,digest),
    revoke(){granted=false;generation='doc-replaced';},
    regrant(){granted=true;generation='doc-fresh-grant';},
  };
}

for (const platform of ['android','ios'] as const) {
  test(platform+' neighborhood upload accepts the delayed live receipt once', {timeout:10_000}, async t => {
    const f=await fixture(t,platform,'commit');
    await f.queued;
    assert.deepEqual(f.native.finals,[]);
    assert.deepEqual(await f.rightBlob(),bytes);
    f.release();
    const result=await f.result;
    assert.deepEqual(f.native.finals,[result]);
    assert.deepEqual(result,{ok:true,uploadId:f.native.uploadId,status:'complete',rail:'blossom-neighborhood',
      url:'blossom:sha256:'+digest,sha256:digest,size:bytes.length,mimeType:'application/octet-stream'});
    assert.deepEqual(f.native.progress,[chunkBytes,bytes.length]);
    assert.deepEqual(await f.leftBlob(),bytes);
    assert.deepEqual(f.packets,['open','write','write','commit','close']);
  });

  for (const change of ['leave','leave group','peer rejoin','grant regrant','withdraw upload offer','reoffer upload'] as const) {
    test(platform+' neighborhood upload does not complete after '+change+' with receipt queued', {timeout:10_000}, async t => {
      const f=await fixture(t,platform,'commit',change==='leave group');
      await f.queued;
      assert.deepEqual(f.native.finals,[]);
      assert.deepEqual(await f.rightBlob(),bytes);
      if (change==='leave' || change==='leave group') await f.left.catalog.leave(f.left.owner,f.left.room.id);
      else if (change==='peer rejoin') {
        await Promise.all([f.left.advertise(null),f.left.advertise(true)]);
        assert.equal((await f.left.catalog.peers(f.left.owner,f.left.room.id))[0]?.address,f.left.address);
      } else if (change==='grant regrant') {
        f.revoke();
        f.regrant();
      } else if (change==='reoffer upload') {
        await Promise.all([f.left.advertise(false),f.left.advertise(true)]);
      } else await f.left.advertise(false);
      f.release();
      const result=await f.result;
      assert.deepEqual(result,{ok:false,uploadId:f.native.uploadId,status:'failed',rail:'blossom-neighborhood',error:'outcome unknown'});
      assert.deepEqual(f.native.finals,[{...result,error:'revoked'}]);
      assert.equal(f.upload.hasCloseRisk('upload-source'),true);
      assert.deepEqual(await f.rightBlob(),bytes,'The peer already committed before revocation');
      assert.deepEqual(f.packets,['open','write','write','commit','close']);
      if (change==='leave' || change==='leave group') await assert.rejects(f.leftBlob(),/not found/);
    });
  }

  test(platform+' neighborhood upload withholds stale chunk progress and does not send a commit', {timeout:10_000}, async t => {
    const f=await fixture(t,platform,'first-chunk');
    await f.queued;
    assert.deepEqual(f.native.progress,[]);
    await f.left.advertise(false);
    f.release();
    const result=await f.result;
    assert.equal(result.error,'outcome unknown');
    assert.deepEqual(f.native.finals,[{...result,error:'revoked'}]);
    assert.deepEqual(f.native.progress,[]);
    assert.deepEqual(f.packets,['open','write','close']);
    assert.equal(await f.rightBlob(),null);
  });
}
