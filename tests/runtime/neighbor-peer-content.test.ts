import test,{type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomBytes} from 'node:crypto';
import {finalizeEvent,getPublicKey} from 'nostr-tools/pure';
import {DiskSQLite,registration} from '../storage/harness.ts';
import {createNeighborCatalog} from '../../src/neighbor/catalog.ts';
import {openCatalogStorage} from '../../src/neighbor/catalog-storage.ts';
import {createPeerContent} from '../../src/neighbor/peer-content-client.ts';
import {ownedPublicArtifacts} from '../../src/neighbor/peer-content-own.ts';
import {chunkBytes,maxBytes,type Message} from '../../src/neighbor/peer-content-rpc.ts';
import {defaultOffer} from '../../src/neighbor/catalog-types.ts';
import {createContentService,type OwnContent} from '../../src/neighbor/peer-content-service.ts';
import {verifyArtifact,verifyManifest} from '../../src/napplets/verified-artifact.ts';
import {createUpdateExchange} from '../../src/neighbor/update-exchange.ts';
import {descriptorForPublishedArtifact} from '../../src/napplets/published-host-input.ts';
import {openPublishedArtifactCache} from '../../src/napplets/published-artifact-cache.ts';

const sha=(v:string|Uint8Array)=>createHash('sha256').update(v).digest('hex');
const random=()=>randomBytes(32).toString('hex');
async function side(t:TestContext, index:string) {
  const disk=new DiskSQLite();
  const catalog=createNeighborCatalog(await openCatalogStorage(disk,'ios',random),async v=>sha(v),random,[],async v=>sha(v));
  t.after(async()=>{await catalog.close();disk.cleanup();});
  const owner=registration({user:index.repeat(64)}), peer={owner,peerKey:random(),session:index,ephemeral:false};
  await catalog.setLink(owner,peer.peerKey,'proximity','Peer',{session:peer.session});
  const [near]=await catalog.list(owner);
  const group=await catalog.resolve(owner,near.address);
  return {catalog,peer,group};
}
async function pair(t:TestContext,mutate?:(packet:Message)=>void|Promise<void>,own?:OwnContent) {
  const a=await side(t,'a'), b=await side(t,'b'), token=()=>randomBytes(16).toString('hex');
  const left=createPeerContent(async(_session,p)=>{await right.receivePeerContent(b.catalog,b.peer,p);},token,async v=>sha(v));
  const right=createPeerContent(async(_session,p)=>{await mutate?.(p);await left.receivePeerContent(a.catalog,a.peer,p);},token,async v=>sha(v),own);
  t.after(()=>{left.closePeerContent(a.peer.session);right.closePeerContent(b.peer.session);});
  return {a,b,left,right};
}
test('peer RPC uploads and fetches signed events and hash-verified multi-chunk and empty files',async t=>{
  const {a,b,left}=await pair(t);
  const bytes=new Uint8Array(randomBytes(19_123)), digest=sha(bytes);
  await left.uploadBlob(a.catalog,a.peer,{wireKey:'nearby',scope:'peer'},digest,bytes);
  assert.equal(await b.catalog.content.getBlob(b.peer.owner,b.group,digest),null);
  const direct={channelKey:b.group.channelKey,peerKey:b.peer.peerKey};
  assert.deepEqual(await b.catalog.content.getBlob(b.peer.owner,direct,digest),bytes);
  assert.deepEqual(await left.fetchBlob(a.catalog,a.peer,'nearby','peer',digest),bytes);
  const empty=new Uint8Array();
  await left.uploadBlob(a.catalog,a.peer,{wireKey:'nearby',scope:'neighborhood'},sha(empty),empty);
  assert.deepEqual(await left.fetchBlob(a.catalog,a.peer,'nearby','neighborhood',sha(empty)),empty);
  const event=JSON.parse(JSON.stringify(finalizeEvent({kind:1,created_at:101,content:'local signed history',tags:[]},new Uint8Array(32).fill(3))));
  await b.catalog.content.putEvent(b.peer.owner,b.group,event);
  assert.deepEqual(await left.fetchEvents(a.catalog,a.peer,'nearby','neighborhood',[{kinds:[1]}]),[event]);
  assert.deepEqual(await left.fetchEvents(a.catalog,a.peer,'nearby','peer',[{kinds:[1]}]),[]);
  await assert.rejects(left.fetchBlob(a.catalog,a.peer,'nearby','neighborhood',digest),/not found/);
});
test('peer RPC detects changed chunk bytes and caches only the full verified object',async t=>{
  const {a,b,left}=await pair(t,p=>{if(typeof p.data==='string')p.data=p.data.startsWith('A')?'B'+p.data.slice(1):'A'+p.data.slice(1);});
  const bytes=new Uint8Array(randomBytes(9003)),digest=sha(bytes);
  await b.catalog.content.putBlob(b.peer.owner,b.group,digest,bytes);
  await assert.rejects(left.fetchBlob(a.catalog,a.peer,'nearby','neighborhood',digest),/invalid/);
  assert.equal(await a.catalog.content.getBlob(a.peer.owner,a.group,digest),null);
});
test('retiring the source session during transfer prevents later chunks and a stale completion',async t=>{
  const state=await pair(t,async p=>{
    if(p.step===1 && p.op==='reply')await state.a.catalog.retireLink(state.a.peer.owner.user,state.a.peer.peerKey,state.a.peer.session);
  });
  const {a,b,left}=state, bytes=new Uint8Array(randomBytes(17_000)),digest=sha(bytes);
  await b.catalog.content.putBlob(b.peer.owner,b.group,digest,bytes);
  await assert.rejects(left.fetchBlob(a.catalog,a.peer,'nearby','neighborhood',digest));
  assert.equal(await a.catalog.content.getBlob(a.peer.owner,a.group,digest),null);
});

test('changing Own sharing retires a buffered query or download while ordinary room reads remain available',async t=>{
  const ordinary={...defaultOffer(),blobRead:true}, shared={...ordinary,relayOwn:true,blobOwn:true};
  const signed=(content:string)=>JSON.parse(JSON.stringify(finalizeEvent({kind:1,created_at:123,content,tags:[]},new Uint8Array(32).fill(3))));
  const roomEvent=signed('room announcement'), ownEvent=signed('retained publication');
  const file=new Uint8Array(chunkBytes+1), digest=sha(file);
  let duringReply:(p:Message)=>Promise<void>=async()=>{};
  let duringLookup:()=>void=()=>{};
  const {a,b,left}=await pair(t,p=>duringReply(p),{
    events:async()=>{duringLookup();return [ownEvent];},blob:async()=>file,
  });
  const local=await a.catalog.create(a.peer.owner,{name:'Reading group',autoAccept:true});
  const remote=await b.catalog.create(b.peer.owner,{name:'Reading group',autoAccept:true});
  const room=await b.catalog.resolve(b.peer.owner,remote.address);
  for(const side of [a,b])await side.catalog.receiveChannels(side.peer.owner,side.peer.peerKey,side.peer.session,[{wireKey:room.wireKey,offer:shared}]);
  assert.equal((await a.catalog.resolve(a.peer.owner,local.address)).wireKey,room.wireKey);
  const offer=(flags:typeof ordinary)=>b.catalog.setOffer(b.peer.owner,remote.id,flags);
  await offer(shared);
  await b.catalog.content.putEvent(b.peer.owner,room,roomEvent);
  const query=()=>left.fetchEvents(a.catalog,a.peer,room.wireKey,'neighborhood',[{}]);
  const download=()=>left.fetchBlob(a.catalog,a.peer,room.wireKey,'neighborhood',digest);
  assert.deepEqual((await query()).map(e=>e.id).sort(),[ownEvent.id,roomEvent.id].sort());
  duringReply=async p=>{if(p.op==='reply' && p.step===0){await offer(ordinary);await offer(shared);}};
  await assert.rejects(query(),/denied/);
  duringReply=async p=>{if(p.op==='reply' && p.step===1)await offer(ordinary);};
  await assert.rejects(download(),/denied/);
  duringReply=async()=>{};
  await offer(shared);
  let committed:Promise<unknown>|undefined;
  duringLookup=()=>{committed=offer(ordinary);};
  await assert.rejects(query(),/denied/);await committed;
  assert.deepEqual(await query(),[roomEvent]);
  await b.catalog.content.putBlob(b.peer.owner,room,digest,file);
  assert.deepEqual(await download(),file);
});

test('Own providers return only the current author’s retained public signed artifact and verified body',async t=>{
  const disk=new DiskSQLite();t.after(()=>disk.cleanup());
  const sk=new Uint8Array(32).fill(1),pubkey=getPublicKey(sk),owner=registration({user:pubkey,publisher:pubkey,appId:'owned'});
  const peer={owner,peerKey:random(),session:'peer',ephemeral:false},own=ownedPublicArtifacts(disk);
  const bytes=new TextEncoder().encode('<!doctype html><html><head><title>Owned</title></head><body>ok</body></html>'),digest=sha(bytes);
  const event=JSON.parse(JSON.stringify(finalizeEvent({kind:35129,created_at:123,content:'',
    tags:[['d','owned'],['path','/index.html',digest],['x',sha(digest+' /index.html\n'),'aggregate'],['requires','theme']]},sk)));
  const manifest=await verifyManifest({kind:35129,pubkey,identifier:'owned',relayHints:[]},event);
  const cache=await openPublishedArtifactCache(disk,{owner,epoch:1,currentEpoch:()=>1});
  await cache.put(await verifyArtifact(manifest,bytes));await cache.close();
  assert.deepEqual(await own.events(peer,[{kinds:[35129]}]),[event]);assert.deepEqual(await own.blob(peer,digest),bytes);
  const other={...peer,owner:registration({user:random()})};
  assert.deepEqual(await own.events(other,[{}]),[]);assert.equal(await own.blob(other,digest),null);
  const db=disk.raw('hypergolic-published-artifacts-v1.db');
  db.prepare('UPDATE verified_published_artifacts SET html=?').run(new Uint8Array([1,2,3]));
  assert.equal(await own.blob(peer,digest),null);
});

async function signedUpdate(time:number, icon:Uint8Array, kind:15129|35129|5129=35129, label=String(time)) {
  const body=new TextEncoder().encode('<!doctype html><html><head><title>Garden</title></head><body>'+label+'</body></html>');
  const names=kind===35129?[['d','garden']]:[];
  const event=JSON.parse(JSON.stringify(finalizeEvent({kind,created_at:time,content:'Garden',
    tags:[...names,['x',sha(body)],['icon',sha(icon),'image/png']]},new Uint8Array(32).fill(4))));
  const coordinate=kind===5129?{kind,eventId:event.id}:
    kind===15129?{kind,pubkey:event.pubkey,identifier:'' as const,relayHints:[]}:
    {kind,pubkey:event.pubkey,identifier:'garden',relayHints:[]};
  const manifest=await verifyManifest(coordinate,event);
  const artifact=await verifyArtifact(manifest,body);
  return {artifact,pin:descriptorForPublishedArtifact(artifact,'00000000-0000-4000-8000-000000000001'),event,body};
}
const artwork=new Uint8Array(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aNM0AAAAASUVORK5CYII=','base64'));

test('installed-version exchange sends the original manifest, fetches its two signed files and stages only an opted-in installed slot',async t=>{
  const [prior,next]=await Promise.all([signedUpdate(100,artwork),signedUpdate(101,artwork)]);
  await checkExchange(t,35129,prior,next);
});

for (const kind of [15129,35129] as const) test(`kind ${kind} exchange fetches the lowest-ID replacement at the installed timestamp only with consent`,async t=>{
  const [one,two]=await Promise.all([signedUpdate(100,artwork,kind,'one'),signedUpdate(100,artwork,kind,'two')]);
  const [next,prior]=one.event.id<two.event.id?[one,two]:[two,one];
  await checkExchange(t,kind,prior,next);
});

type SignedUpdate=Awaited<ReturnType<typeof signedUpdate>>;
async function checkExchange(t:TestContext,kind:15129|35129,prior:SignedUpdate,next:SignedUpdate) {
  const {a,b,left}=await pair(t);
  const snapshot=await signedUpdate(101,artwork,5129);
  const otherKind=await signedUpdate(101,artwork,kind===15129?35129:15129);
  const pushes:string[]=[]; const files:string[]=[];
  let installed=true,revision=0,published=0,icons=0;
  const receiver=createUpdateExchange({
    installed:()=>installed?[prior.pin]:[],retained:async()=>prior.artifact,icon:async()=>assert.fail(),
    file:async(c,p,w,h)=>{files.push(h);return left.fetchUpdateFile(c,p,w,h);},
    push:async()=>assert.fail(),published:()=>assert.fail(),staged:()=>{revision++;},
  });
  const sender=createUpdateExchange({
    installed:()=>[next.pin,snapshot.pin],retained:async(_owner,pin)=>pin.eventId===next.event.id?next.artifact:snapshot.artifact,
    icon:async(_owner,_artifact,source)=>{assert.equal(source,'published');icons++;return artwork;},
    file:async()=>assert.fail(),published:()=>{published++;},staged:()=>assert.fail(),
    push:async(_session,wire,json)=>{pushes.push(json);await receiver.receive(a.catalog,a.peer,wire,JSON.parse(json));return true;},
  });
  const share=()=>sender.installed(b.catalog,b.peer.owner,next.pin,'published');
  const receive=()=>receiver.receive(a.catalog,a.peer,'nearby',next.event);
  await share();
  assert.equal(icons,0);
  await b.catalog.updates.setChoice(b.peer.owner,b.group.channelKey,'share',true);
  await share(); await sender.offer(b.catalog,b.peer);
  assert.equal(published,1);
  assert.deepEqual(pushes.map(x=>JSON.parse(x)),[next.event]);
  assert.deepEqual(files,[]);
  await a.catalog.updates.setChoice(a.peer.owner,a.group.channelKey,'get',true);
  installed=false; await receive(); installed=true;
  for (const {event} of [prior,snapshot,otherKind]) await receiver.receive(a.catalog,a.peer,'nearby',event);
  await sender.installed(b.catalog,b.peer.owner,snapshot.pin,'published');
  assert.deepEqual(files,[]);
  await Promise.all([receive(),receive()]);
  assert.equal(revision,1);
  assert.deepEqual(files,[sha(next.body),sha(artwork)]);
  assert.deepEqual(await a.catalog.updates.list(a.peer.owner,a.group.channelKey,'get'),[next.event]);
  assert.deepEqual(await a.catalog.updates.file(a.peer.owner,a.group.channelKey,sha(next.body),'get'),next.body);
  assert.deepEqual(await a.catalog.updates.file(a.peer.owner,a.group.channelKey,sha(artwork),'get'),artwork);
  assert.deepEqual(await a.catalog.updates.list(a.peer.owner,a.group.channelKey,'share'),[]);
  await assert.rejects(left.fetchUpdateFile(a.catalog,a.peer,'nearby',sha(prior.body)));
  await receive(); assert.equal(files.length,2);
}

test('a missing or mismatched signed update proof cannot extend a Resource lease, and disabling Get aborts staging in flight',async t=>{
  const next=await signedUpdate(105,artwork), prior=await signedUpdate(99,artwork);
  let changeProof=true,extended=0;
  const {a,b,left}=await pair(t,p=>{
    if (changeProof && p.manifest) p.manifest=prior.event;
  });
  await b.catalog.updates.setChoice(b.peer.owner,b.group.channelKey,'share',true);
  await b.catalog.updates.save(b.peer.owner,b.group.channelKey,'share',next.artifact,artwork);
  await assert.rejects(left.fetchUpdateFile(a.catalog,a.peer,'nearby',sha(next.body),()=>{extended++;}));
  assert.equal(extended,0);
  changeProof=false;
  let staged=false; const room=a.group.channelKey,owner=a.peer.owner;
  await a.catalog.updates.setChoice(owner,room,'get',true);
  const receiver=createUpdateExchange({
    installed:()=>[prior.pin],retained:async()=>prior.artifact,icon:async()=>assert.fail(),published:()=>assert.fail(),push:async()=>assert.fail(),
    staged:()=>{staged=true;},file:(catalog,peer,wire,hash)=>left.fetchUpdateFile(catalog,peer,wire,hash,async()=>{
      extended++;await catalog.updates.setChoice(owner,room,'get',false);await catalog.updates.setChoice(owner,room,'get',true);
    }),
  });
  await assert.rejects(receiver.receive(a.catalog,a.peer,'nearby',next.event));
  assert.equal(extended,1);assert.equal(staged,false);
  assert.deepEqual(await a.catalog.updates.list(owner,room,'get'),[]);
});

test('a signed version above the ordinary 10 MiB limit opens on the peer and serves its first chunk',async t=>{
  const b=await side(t,'b'),owner=b.peer.owner,target=b.group.channelKey;
  const html=new TextEncoder().encode('<!doctype html><html><head><title>Large</title></head><body>'+' '.repeat(maxBytes)+'</body></html>');
  const digest=sha(html),key=new Uint8Array(32).fill(6);
  const event=JSON.parse(JSON.stringify(finalizeEvent({kind:35129,created_at:10,content:'Large update',tags:[['d','large'],['x',digest]]},key)));
  const manifest=await verifyManifest({kind:35129,pubkey:event.pubkey,identifier:'large',relayHints:[]},event);
  await b.catalog.updates.setChoice(owner,target,'share',true);
  await b.catalog.updates.save(owner,target,'share',await verifyArtifact(manifest,html));
  const replies:Message[]=[];
  const server=createContentService(async(_session,packet)=>{replies.push(packet);},async bytes=>sha(bytes));
  t.after(()=>server.close(b.peer.session));
  const id='d'.repeat(32);
  const open={type:'content',op:'open',id,step:0,scope:'neighborhood',wireKey:'nearby',digest};
  await server.receive(b.catalog,b.peer,{...open,mode:'fetchUpdateFile'});
  assert.equal(replies[0]?.size,html.length);assert.equal(replies[0]?.digest,digest);
  assert.deepEqual(replies[0]?.manifest,event);
  await server.receive(b.catalog,b.peer,{type:'content',op:'read',id,step:1,offset:0});
  assert.equal(replies[1]?.offset,chunkBytes);
  assert.deepEqual(Buffer.from(replies[1]?.data as string,'base64'),Buffer.from(html.subarray(0,chunkBytes)));
  await server.receive(b.catalog,b.peer,{...open,mode:'uploadBlob',id:'c'.repeat(32),size:html.length});
  assert.equal(replies[2]?.ok,false);
});

test('Own file revocation covers an opened download, an overlapping lookup and other rooms only by their own choices',async t=>{
  const ordinary={...defaultOffer(),blobRead:true}, shared={...ordinary,relayOwn:true,blobOwn:true};
  const ownEvent=JSON.parse(JSON.stringify(finalizeEvent({kind:1,created_at:124,content:'retained publication',tags:[]},new Uint8Array(32).fill(4))));
  const file=new Uint8Array(2*chunkBytes+1).fill(7), digest=sha(file);
  let duringReply:(p:Message)=>Promise<void>=async()=>{};
  let duringLookup:()=>void=()=>{};
  const {a,b,left}=await pair(t,p=>duringReply(p),{
    events:async()=>[ownEvent],blob:async()=>{duringLookup();return file;},
  });
  async function room(name:string) {
    await a.catalog.create(a.peer.owner,{name,autoAccept:true});
    const remote=await b.catalog.create(b.peer.owner,{name,autoAccept:true});
    await b.catalog.setOffer(b.peer.owner,remote.id,shared);
    const channel=await b.catalog.resolve(b.peer.owner,remote.address);
    return {id:remote.id,wireKey:channel.wireKey,channel};
  }
  const first=await room('Reading group'), other=await room('Garden club');
  const announced=[first,other].map(r=>({wireKey:r.wireKey,offer:shared}));
  for(const side of [a,b])await side.catalog.receiveChannels(side.peer.owner,side.peer.peerKey,side.peer.session,announced);
  const offer=(target:{id:string},flags:typeof ordinary)=>b.catalog.setOffer(b.peer.owner,target.id,flags);
  const download=(target:{wireKey:string})=>left.fetchBlob(a.catalog,a.peer,target.wireKey,'neighborhood',digest);
  const query=(target:{wireKey:string})=>left.fetchEvents(a.catalog,a.peer,target.wireKey,'neighborhood',[{}]);
  assert.deepEqual(await download(first),file);

  // Opened, size and digest sent, but no chunk returned yet.
  duringReply=async p=>{if(p.op==='reply' && p.step===0)await offer(first,{...shared,blobOwn:false});};
  await assert.rejects(download(first),/denied/);
  duringReply=async()=>{};
  await offer(first,shared);

  // Revocation partway through a multi-chunk download.
  duringReply=async p=>{if(p.op==='reply' && p.step===2)await offer(first,{...shared,blobOwn:false});};
  await assert.rejects(download(first),/denied/);
  duringReply=async()=>{};
  await offer(first,shared);

  // The Own file lookup is still running when revocation commits.
  // Even the size and digest of the retired Own file stay unsent.
  let committed:Promise<unknown>|undefined, opened:unknown;
  duringReply=async p=>{if(p.op==='reply' && p.step===0)opened=p.ok;};
  duringLookup=()=>{committed??=offer(first,ordinary);};
  await assert.rejects(download(first),/denied/);await committed;
  assert.equal(opened,false);
  duringLookup=()=>{};duringReply=async()=>{};
  await assert.rejects(download(first),/not found/);

  // Turning off Own files leaves an open Own event query in the same room alone.
  await offer(first,{...shared,blobOwn:true});
  duringReply=async p=>{if(p.op==='reply' && p.step===0)await offer(first,{...shared,blobOwn:false});};
  assert.deepEqual((await query(first)).map(e=>e.id),[ownEvent.id]);

  // Revoking Own in one room leaves transfers and fresh reads in another room unchanged.
  duringReply=async p=>{if(p.op==='reply' && p.step===1)await offer(first,ordinary);};
  assert.deepEqual(await download(other),file);
  duringReply=async()=>{};
  assert.deepEqual((await query(other)).map(e=>e.id),[ownEvent.id]);
  assert.deepEqual(await query(first),[]);

  // Ordinary room files remain readable under the remaining Read permission.
  await b.catalog.content.putBlob(b.peer.owner,first.channel,digest,file);
  assert.deepEqual(await download(first),file);
});
