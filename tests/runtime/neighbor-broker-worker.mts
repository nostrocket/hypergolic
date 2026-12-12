import assert from 'node:assert/strict';
import {createHash,randomBytes} from 'node:crypto';
import {registerHooks} from 'node:module';
import {mock} from 'node:test';
import {createNeighborCatalog} from '../../src/neighbor/catalog.ts';
import {defaultOffer} from '../../src/neighbor/catalog-types.ts';
import type {NativeRegistration} from '../../src/runtime/capability-protocol.ts';
import {openCatalogStorage} from '../../src/neighbor/catalog-storage.ts';
import {DiskSQLite,registration} from '../storage/harness.ts';

const disk=new DiskSQLite();
const random=()=>randomBytes(32).toString('hex');
const open=async()=>createNeighborCatalog(await openCatalogStorage(disk,'android',random),
  async value=>createHash('sha256').update(value).digest('hex'),random);
let catalog=await open();
const nativeCalls:{registration:NativeRegistration;routes:unknown[]}[]=[];
const withdrawals:{registration:NativeRegistration;address:string}[]=[];
const unexpected=()=>assert.fail('Listing peers or binding a route contacted a transport');
const ready=()=>{};
const source=(file:string)=>new URL('../../src/'+file,import.meta.url).href;
mock.module(source('neighbor/catalog-native.ts'),{exports:{getNeighborCatalog:async()=>catalog}});
mock.module(source('neighbor/link-service.ts'),{exports:{
  beginNeighborPair:unexpected,connectedNeighbor:unexpected,nearbyReady:ready,observeNeighborEvents:ready,refreshNearbyConnections:unexpected,
}});
mock.module(source('neighbor/peer-content.ts'),{exports:{fetchEvents:unexpected}});
mock.module(source('neighbor/native.ts'),{exports:{neighborLink:{
  setRoutes(origin:string,routes:string){nativeCalls.push({registration:JSON.parse(origin),routes:JSON.parse(routes)});},
  removeRoute(origin:string,address:string){withdrawals.push({registration:JSON.parse(origin),address});},
}}});
mock.module('expo',{exports:{requireNativeModule:()=>({}),requireOptionalNativeModule:()=>null}});
// Metro resolves extensionless siblings in this production entry point.
const nativePort=source('runtime/native-approval-port.ts');
const metro=registerHooks({resolve(specifier,context,next){
  if(context.parentURL===nativePort && specifier.startsWith('.') && !specifier.endsWith('.ts'))return next(specifier+'.ts',context);
  return next(specifier,context);
}});
const {dispatchNeighbor,revokeNeighbor}=await import('../../src/neighbor/broker.ts');
const {loadNativeApprovalPort}=await import('../../src/runtime/native-approval-port.ts');
const native=loadNativeApprovalPort();
const {refreshDestinations}=await import('../../src/neighbor/publication-routes.ts');
const account=registration();
const registrationFor=(appId:string,sessionId:string):NativeRegistration=>({
  user:account.user,publisher:account.publisher,appId,version:account.version,instanceId:sessionId,sessionId,generation:sessionId,
  epoch:1,fixture:'published',domains:['outbox','neighbor'],
});
const original=registrationFor('first','original'),reopened=registrationFor('first','reopened'),foreign=registrationFor('second','foreign');
const visible=(request:Record<string,unknown>)=>dispatchNeighbor(original,request,account.assertActive,account.assertActive);
async function savedAddresses() {
  for(let index=0;index<128;index++)await catalog.setLink(account,'phone-'+index,'proximity','Phone '+index,{session:'link-'+index});
  const list=await visible({type:'neighbor.list',id:'list'});
  assert.equal(list.error,undefined);
  const [nearby]=list.neighborhoods as {id:string}[];
  const result=await visible({type:'neighbor.peers',id:'peers',neighborhood:nearby.id});
  assert.equal(result.error,undefined);
  const peers=result.peers as {name:string;address:string}[];
  assert.equal(peers.length,128);
  assert.equal(new Set(peers.map(peer=>peer.address)).size,128);
  const saved=peers.find(peer=>peer.name==='Phone 127')!.address;
  revokeNeighbor(original);
  assert.deepEqual(nativeCalls,[]);

  await catalog.close();
  catalog=await open();
  await catalog.setLink(account,'phone-127','proximity','Phone 127',{session:'new-link'});
  await assert.rejects(native.bindNeighborDestination!(foreign,saved,account.assertActive),/not found/);
  assert.deepEqual(nativeCalls,[]);
  await native.bindNeighborDestination!(reopened,saved,account.assertActive);
  assert.deepEqual(nativeCalls,[{registration:reopened,routes:[{address:saved,wireKey:'nearby',peerKey:'phone-127',
    peers:[{peerKey:'phone-127',session:'new-link'}]}]}]);
}

async function withdrawBeforeRegrant() {
  const scope={...original,assertActive:account.assertActive};
  const peer='9'.repeat(64),session='current-link';
  await catalog.setLink(scope,peer,'proximity','Paired phone',{session});
  const room=await catalog.create(scope,{name:'Workshop',autoAccept:true});
  const {wireKey}=await catalog.resolve(scope,room.address);
  const offer={...defaultOffer(),relayWrite:true};
  const advertise=(enabled:boolean)=>catalog.receiveChannels(scope,peer,session,[{wireKey,offer:{...offer,relayWrite:enabled}}]);
  await advertise(true);
  const [direct]=await catalog.peers(scope,room.id);
  const nearby=(await catalog.list(scope)).find(row=>row.name==='nearby')!;
  for (const address of [room.address,direct!.address!,nearby.address]) {
    await native.bindNeighborDestination!(original,address,account.assertActive);
  }
  // Enqueue both mutations before an asynchronous route refresh can read the withdrawn state.
  await Promise.all([advertise(false),advertise(true)]);
  assert.deepEqual(withdrawals.map(row=>row.address).sort(),[room.address,direct!.address!].sort());
  assert.ok(withdrawals.every(row=>row.registration.generation===original.generation));
  await refreshDestinations(catalog,scope.user);
  assert.equal(nativeCalls.at(-1)?.routes.length,3);
  withdrawals.length=0;
  await catalog.leave(scope,room.id);
  assert.deepEqual(withdrawals.map(row=>row.address).sort(),[room.address,direct!.address!].sort());
  revokeNeighbor(original);
  assert.deepEqual(nativeCalls.at(-1),{registration:original,routes:[]});
}

try {
  if (process.argv[2]==='withdraw') await withdrawBeforeRegrant();
  else await savedAddresses();
}finally{
  revokeNeighbor(original);revokeNeighbor(reopened);revokeNeighbor(foreign);
  metro.deregister();await catalog.close();disk.cleanup();
}
