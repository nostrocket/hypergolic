import assert from 'node:assert/strict';
import {createHash,randomBytes} from 'node:crypto';
import test, {type TestContext} from 'node:test';
import {finalizeEvent} from 'nostr-tools/pure';
import {createNeighborCatalog} from '../../src/neighbor/catalog.ts';
import {openCatalogStorage} from '../../src/neighbor/catalog-storage.ts';
import {NativeIdentityVault} from '../../src/security/native-identity-vault.ts';
import {VaultError,type VaultSnapshot} from '../../src/security/identity-vault-model.ts';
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
  assert.equal((await c.resolve(owner,nearby.address)).conversationName,undefined);
  assert.equal((await c.resolve(owner,privateNearby.address)).conversationName,'nearby');
  const openRoom=await c.create(owner,{name:'Open',autoAccept:true});
  assert.equal((await c.resolve(owner,openRoom.address)).conversationName,undefined);
  await c.leave(owner,openRoom.id);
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

test('encounter tickets bind the token to one neighborhood even when display names repeat',async t=>{
  const {catalog}=await fixture(t);
  await catalog.setLink(owner,'phone','proximity','Phone',{session:'paired'});
  await catalog.createManaged(owner,'Studio',false);
  await catalog.createManaged(owner,'Studio',false);
  const [older,newer]=(await catalog.management(owner)).rooms;
  const scanned=hex(99);
  await catalog.inviteManaged(owner,older.channelKey,'phone','paired');
  await catalog.inviteManaged(owner,newer.channelKey,'phone','paired',scanned);
  await catalog.inviteManaged(owner,older.channelKey,'phone','paired',hex(100));
  const {invitations}=await catalog.pendingForPeer(owner,'phone','paired');
  assert.equal(invitations.length,2);
  assert.equal(invitations.find(ticket=>ticket.token===scanned)?.wireKey,newer.wireKey);
  assert.equal(invitations.some(ticket=>ticket.token===hex(100)),false);
  await catalog.close();
});

test('committed native account deletion cleans only that account and recovers from an interrupted key deletion',async t=>{
  const {catalog,open}=await fixture(t),{module}=harness();
  let current=catalog, failErase=true, failData=true;
  const erased:string[]=[], dataErased:string[]=[];
  const hooks={
    prepare:(vault:string,account:string)=>current.markIdentityErasure(vault,account),
    reconcile:(snapshot:VaultSnapshot)=>current.reconcileIdentityErasures(snapshot.vaultId,snapshot.identities.map(i=>i.pubkey),
      snapshot.pendingDeletion,async account=>{
        if(failErase)throw Error('Native key store unavailable');
        erased.push(account);
      },async account=>{
        if(failData)throw Error('Napplet data unavailable');
        dataErased.push(account);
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
  // Napplet data is cleared last, and the marker survives until that succeeds too.
  failErase=false;await assert.rejects(restarted.open(),VaultError);
  assert.deepEqual([erased,dataErased],[[second],[]]);
  failData=false;await restarted.open();await restarted.open();
  assert.deepEqual([erased,dataErased],[[second,second],[second]]);
  await assert.rejects(current.resolve(visitor,theirs.address),/not found/);
  assert.equal((await current.resolve(owner,mine.address)).peers.length,0);
  await current.close();
});

test('unrelated vaults, present identities and pending native deletions cannot clear retained user data',async t=>{
  const {catalog:c}=await fixture(t),target=await c.create(visitor,{name:'Retained'});
  await c.markIdentityErasure(first.vaultId,second);
  const calls:string[]=[],erase=async(user:string)=>{calls.push(user);};
  await c.reconcileIdentityErasures('another_native_vault',[pubkey],null,erase,erase);
  await c.reconcileIdentityErasures(first.vaultId,[pubkey],second,erase,erase);
  assert.deepEqual(calls,[]);assert.ok(await c.resolve(visitor,target.address));
  await c.reconcileIdentityErasures(first.vaultId,[pubkey,second],null,erase,erase);
  await c.reconcileIdentityErasures(first.vaultId,[pubkey],null,erase,erase);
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
