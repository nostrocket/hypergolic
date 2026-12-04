import assert from 'node:assert/strict';
import {createHash,randomBytes} from 'node:crypto';
import test, {type TestContext} from 'node:test';
import {createNeighborCatalog} from '../../src/neighbor/catalog.ts';
import {finalizeEvent} from 'nostr-tools/pure';
import {openCatalogStorage} from '../../src/neighbor/catalog-storage.ts';
import {defaultOffer} from '../../src/neighbor/catalog-types.ts';
import {NativeIdentityVault} from '../../src/security/native-identity-vault.ts';
import type {VaultSnapshot} from '../../src/security/identity-vault-model.ts';
import {first,harness,pubkey,second} from '../security/native-vault-harness.ts';
import {DiskSQLite,hex,registration} from '../storage/harness.ts';

const hash=(value:string|Uint8Array)=>createHash('sha256').update(value).digest('hex');
const random=()=>randomBytes(32).toString('hex');
const owner={...registration(),user:pubkey}, visitor={...owner,user:second};
async function fixture(t:TestContext) {
  const disk=new DiskSQLite();
  const open=async()=>createNeighborCatalog(await openCatalogStorage(disk,'ios',random),async value=>hash(value),random,[],async bytes=>hash(bytes));
  t.after(()=>disk.cleanup());
  return {catalog:await open(),open};
}

test('an authenticated room relay is a room route, never a saved phone or a directly addressable guest peer',async t=>{
  const {catalog}=await fixture(t);
  const peer=random(), wire=random(), session='first', name='Workshop';
  await catalog.setLink(owner,'phone','local','Colleague',{session:'ordinary',nearby:false});
  await catalog.connectRoomRelay(owner,peer,session,wire,name);
  const rooms=await catalog.list(owner), room=rooms.find(r=>r.name===name)!;
  assert.equal(room.reachable,1);
  assert.equal(rooms.find(r=>r.name==='nearby')!.reachable,0);
  const route=await catalog.resolve(owner,room.address);
  assert.deepEqual(route.peers,[{peerKey:peer,session,link:'proximity',offer:defaultOffer()}]);
  const [carrier]=await catalog.peers(owner,room.id);
  assert.deepEqual(carrier,{id:carrier.id,reachable:true,link:'proximity',services:[]});
  assert.equal(room.peers,1);
  const management=await catalog.management(owner);
  assert.equal(management.rooms[0].reachable,1);
  assert.deepEqual(management.rooms[0].carriers,[]);
  assert.deepEqual(management.peers.map(row=>row.name),['Colleague']);
  assert.deepEqual((await catalog.listConnections(owner)).map(row=>row.peerKey),['phone']);
  const other=await catalog.create(owner,{name:'Other'});
  assert.deepEqual(await catalog.inviteChoices(owner,other.id),[]);
  await assert.rejects(catalog.resolve(owner,'neighborhood://'+carrier.id),/not found/);
  await assert.rejects(catalog.invite(owner,other.id,[carrier.id]),/not found/);
  await assert.rejects(catalog.inviteManaged(owner,route.channelKey,peer),/not found/);
  await assert.rejects(catalog.incomingRoute(owner,peer,session,'nearby'),/denied/);
  await assert.rejects(catalog.channelsForPeer(owner,peer,session),/denied/);
  assert.deepEqual(await catalog.forwardPeers(owner,peer,session,wire,false),[]);
  await catalog.close();
});

test('retiring a room relay preserves signed room history and membership; fresh reconnect binds only its new session',async t=>{
  const {catalog,open}=await fixture(t);
  const peer=random(), wire=random(), name='Workshop';
  await catalog.connectRoomRelay(owner,peer,'first',wire,name);
  const room=(await catalog.list(owner)).find(r=>r.name===name)!;
  const target=await catalog.incomingRoute(owner,peer,'first',wire);
  assert.deepEqual(target.remoteOffer,defaultOffer());
  const event=finalizeEvent({kind:1,created_at:123,tags:[],content:'Catalog check'},new Uint8Array(32).fill(3));
  const signed=JSON.parse(JSON.stringify(event)) as typeof event;
  assert.equal(await catalog.content.putEvent(owner,target,signed,{peerKey:peer,session:'first'}),true);
  await assert.rejects(catalog.content.putEvent(owner,{...target,peerKey:peer},signed,{peerKey:peer,session:'first'}),/not found/);
  await catalog.retireLink(owner.user,peer,'first');
  await assert.rejects(catalog.incomingRoute(owner,peer,'first',wire),/denied/);
  assert.equal((await catalog.management(owner)).rooms[0].reachable,0);
  await catalog.close();
  const reopened=await open();
  assert.deepEqual((await reopened.resolve(owner,room.address)).peers,[]);
  assert.deepEqual(await reopened.listConnections(owner),[]);
  assert.deepEqual((await reopened.content.query(owner,target,[{}])).map(r=>r.id),[signed.id]);
  await reopened.connectRoomRelay(owner,peer,'second',wire,name);
  await reopened.retireLink(owner.user,peer,'first');
  await assert.rejects(reopened.incomingRoute(owner,peer,'first',wire),/denied/);
  assert.equal((await reopened.resolve(owner,room.address)).peers[0].session,'second');
  assert.equal((await reopened.peers(owner,room.id))[0].address,undefined);
  await reopened.leave(owner,room.id);
  await assert.rejects(reopened.resolve(owner,room.address),/not found/);
  await reopened.close();
});

test('Settings separates temporary connections, saved phones and pending invitations; nearby remains switchable',async t=>{
  const {catalog:c}=await fixture(t);
  await c.setLink(owner,'saved','proximity','Console',{session:'durable'});
  await c.setLink(owner,'temp','local','Visitor',{session:'ephemeral',ephemeral:true,nearby:true});
  await c.renamePeer(owner,'saved','My phone');
  const state=await c.management(owner);
  assert.deepEqual(state.encounters,[{session:'ephemeral',name:'Visitor'}]);
  assert.equal(state.peers[0].name,'My phone');assert.equal(state.peers[0].session,'durable');
  const [nearby]=await c.list(owner);
  await assert.rejects(c.create(owner,{name:'nearby',autoAccept:true}),/unsupported/);
  await assert.rejects(c.createManaged(owner,'nearby',true),/unsupported/);
  const privateNearby=await c.create(owner,{name:'nearby',autoAccept:false});
  assert.notEqual(privateNearby.address,nearby.address);
  await c.createManaged(owner,'nearby',false);
  assert.equal((await c.management(owner)).rooms.length,2);
  await c.setNearbyEnabled(owner,false);
  assert.equal((await c.management(owner)).nearbyEnabled,false);
  assert.equal((await c.list(owner)).filter(r=>r.name==='nearby' && !r.autoAccept).length,2);
  await c.setNearbyEnabled(owner,true);
  assert.equal((await c.list(owner)).find(r=>r.autoAccept)?.name,'nearby');
  const ticket={name:'Friends',wireKey:hex(50),token:hex(51),autoAccept:false};
  await c.receiveInvite(owner,'saved','durable',ticket);
  assert.equal((await c.management(owner)).invitations[0].peerName,'My phone');
  await c.declineInvite(owner,'saved',ticket.token);
  assert.deepEqual((await c.management(owner)).invitations,[]);
  const later={...ticket,token:hex(52)};
  await c.receiveInvite(owner,'saved','durable',later);await c.acceptInvite(owner,'saved',later.token);
  const group=(await c.management(owner)).rooms.find(r=>r.name==='Friends')!;
  assert.deepEqual(group.carriers,['saved']);
  await c.setLink(owner,'other','proximity','Second phone',{session:'second'});
  await c.inviteManaged(owner,group.channelKey,'other');
  await c.inviteManaged(owner,group.channelKey,'other');
  assert.deepEqual((await c.management(owner)).rooms.find(r=>r.name==='Friends')?.invited,['other']);
  await c.retireLink(owner.user,'saved','durable');
  await c.retireLink(owner.user,'temp','ephemeral');
  const after=await c.management(owner);
  assert.deepEqual(after.encounters,[]);
  assert.equal(after.peers.find(p=>p.name==='My phone')?.session,undefined);
  await c.leaveManaged(owner,group.channelKey);await c.forgetPeer(owner,'saved');
  assert.equal((await c.management(owner)).rooms.some(r=>r.name==='Friends'),false);
  assert.deepEqual((await c.management(owner)).peers.map(peer=>peer.name),['Second phone']);
  await c.close();
});

test('committed native account deletion cleans only that account and recovers from an interrupted key deletion',async t=>{
  const {catalog,open}=await fixture(t),{module}=harness();
  let current=catalog, failErase=true;
  const erased:string[]=[];
  const hooks={
    prepare:(vault:string,account:string)=>current.markIdentityErasure(vault,account),
    reconcile:(snapshot:VaultSnapshot)=>current.reconcileIdentityErasures(snapshot.vaultId,snapshot.identities.map(i=>i.pubkey),
      snapshot.pendingDeletion,async account=>{
        if(failErase)throw Error('Native key store unavailable');
        erased.push(account);
      }),
  };
  const vault=new NativeIdentityVault(module,hooks);
  await vault.open();
  const mine=await current.create(owner,{name:'Mine'}), theirs=await current.create(visitor,{name:'Theirs'});
  await vault.addPublicIdentity(second); await vault.select(pubkey);
  assert.equal((await current.resolve(visitor,theirs.address)).peers.length,0);
  assert.deepEqual(erased,[]);
  await assert.rejects(vault.deleteIdentity(pubkey));
  await assert.rejects(vault.deleteLocalKey(second));
  const denied=module.deleteNativeIdentityAsync;
  module.deleteNativeIdentityAsync=async()=>{throw Error('AUTHORIZATION_DENIED');};
  await assert.rejects(vault.deleteIdentity(second));
  module.deleteNativeIdentityAsync=denied;
  await vault.open();
  assert.equal((await current.resolve(visitor,theirs.address)).peers.length,0);
  assert.deepEqual(erased,[]);
  await assert.rejects(vault.deleteIdentity(second));
  assert.ok(!(JSON.parse(await module.openNativeVaultAsync()) as VaultSnapshot).identities.some(account=>account.pubkey===second));
  await current.close();
  current=await open();
  const restarted=new NativeIdentityVault(module,hooks);
  failErase=false;await restarted.open();await restarted.open();
  assert.deepEqual(erased,[second]);
  await assert.rejects(current.resolve(visitor,theirs.address),/not found/);
  assert.equal((await current.resolve(owner,mine.address)).peers.length,0);
  await current.close();
});

test('unrelated vaults, present identities and pending native deletions cannot clear retained user data',async t=>{
  const {catalog:c}=await fixture(t),target=await c.create(visitor,{name:'Retained'});
  await c.markIdentityErasure(first.vaultId,second);
  const calls:string[]=[],erase=async(user:string)=>{calls.push(user);};
  await c.reconcileIdentityErasures('another_native_vault',[pubkey],null,erase);
  await c.reconcileIdentityErasures(first.vaultId,[pubkey],second,erase);
  assert.deepEqual(calls,[]);assert.ok(await c.resolve(visitor,target.address));
  await c.reconcileIdentityErasures(first.vaultId,[pubkey,second],null,erase);
  await c.reconcileIdentityErasures(first.vaultId,[pubkey],null,erase);
  assert.deepEqual(calls,[]);assert.ok(await c.resolve(visitor,target.address));
  await c.close();
});

test('storage usage reports events and file bytes per neighborhood and ends when the room is left',async t=>{
  const {catalog}=await fixture(t);
  await catalog.createManaged(owner,'Studio',false);
  await catalog.createManaged(owner,'Garden',false);
  const rooms=(await catalog.management(owner)).rooms;
  const studio=rooms.find(r=>r.name==='Studio')!, garden=rooms.find(r=>r.name==='Garden')!;
  assert.deepEqual((await catalog.storageUsage(owner))[studio.channelKey],{events:0,fileBytes:0});
  const target={channelKey:studio.channelKey};
  const event=finalizeEvent({kind:1,created_at:123,tags:[],content:'Studio note'},new Uint8Array(32).fill(3));
  await catalog.content.putEvent(owner,target,JSON.parse(JSON.stringify(event)));
  const file=new Uint8Array(2048).fill(7);
  await catalog.content.putBlob(owner,target,hash(file),file);
  const usage=await catalog.storageUsage(owner);
  assert.deepEqual(usage[studio.channelKey],{events:1,fileBytes:2048});
  assert.deepEqual(usage[garden.channelKey],{events:0,fileBytes:0});
  assert.equal(Object.keys(usage).length,3);
  await catalog.leaveManaged(owner,studio.channelKey);
  assert.equal((await catalog.storageUsage(owner))[studio.channelKey],undefined);
  await catalog.close();
});
