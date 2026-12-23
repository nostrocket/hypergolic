import assert from 'node:assert/strict';
import {createHash,randomBytes} from 'node:crypto';
import {registerHooks} from 'node:module';
import {mock} from 'node:test';
import {finalizeEvent,getEventHash,getPublicKey,type NostrEvent} from 'nostr-tools/pure';
import type {IdentityTransition} from '../../src/security/identity-transition.ts';
import type {NeighborLinkState,NeighborPacket,NeighborPublished} from '../../src/neighbor/native.ts';
import {DiskSQLite,deferred} from '../storage/harness.ts';

// Only platform packages are replaced. The service, control frames, catalog, SQLite and event verifier are the shipped code.
type Listeners = {
  onNeighborState:(state:NeighborLinkState)=>void;
  onNeighborPacket:(packet:NeighborPacket)=>void;
  onNeighborPublished:(receipt:NeighborPublished)=>void;
};
const listeners:{[K in keyof Listeners]:Set<Listeners[K]>}={
  onNeighborState:new Set(),onNeighborPacket:new Set(),onNeighborPublished:new Set(),
};
const acknowledged:{session:string;wireKey:string;scope:string;id:string}[]=[];
const forwarded:{session:string;id:string}[]=[];
let closed=0;
const native={
  hasNeighborBluetoothLE:()=>true,
  addListener<K extends keyof Listeners>(name:K,listener:Listeners[K]) {
    listeners[name].add(listener);
    return {remove(){listeners[name].delete(listener);}};
  },
  async ackNeighbor(session:string,wireKey:string,scope:string,id:string){acknowledged.push({session,wireKey,scope,id});},
  async sendNeighborEvent(session:string,_wireKey:string,_scope:string,event:string){forwarded.push({session,id:JSON.parse(event).id});},
  async sendNeighborControl(){},
  async closeNeighbor(){closed++;},
};
const disk=new DiskSQLite();
const digest=(input:string|Uint8Array)=>createHash('sha256').update(input).digest();
mock.module('expo',{exports:{requireNativeModule:()=>native,requireOptionalNativeModule:()=>null}});
mock.module('react-native',{exports:{Platform:{OS:'ios',Version:'18.0'}}});
mock.module('expo-sqlite',{exports:{openDatabaseAsync:disk.openDatabaseAsync.bind(disk)}});
mock.module('expo-crypto',{exports:{
  CryptoDigestAlgorithm:{SHA256:'SHA-256'},
  getRandomBytes:(size:number)=>new Uint8Array(randomBytes(size)),
  digestStringAsync:async(_algorithm:string,input:string)=>digest(input).toString('hex'),
  digest:async(_algorithm:string,input:Uint8Array)=>new Uint8Array(digest(input)).buffer,
}});
// Metro resolves extensionless siblings in production code.
const production=new URL('../../src/',import.meta.url).href;
const metro=registerHooks({resolve(specifier,context,next){
  if(context.parentURL?.startsWith(production) && specifier.startsWith('.') && !specifier.endsWith('.ts'))return next(specifier+'.ts',context);
  return next(specifier,context);
}});
const {beginNeighborPair,nearbyReady,observeNeighborEvents}=await import('../../src/neighbor/link-service.ts');
const {getNeighborCatalog}=await import('../../src/neighbor/catalog-native.ts');
const {NEIGHBOR_DATABASE}=await import('../../src/neighbor/catalog-storage.ts');

const key=(seed:number)=>new Uint8Array(32).fill(seed);
const [ownKey,replacementKey,strangerKey]=[key(1),key(2),key(3)];
const own=getPublicKey(ownKey),replacement=getPublicKey(replacementKey);
const sender={peerKey:'a'.repeat(64),session:'sender-link'},bystander={peerKey:'b'.repeat(64),session:'bystander-link'};
const delivered:{user:string;id:string}[]=[];
observeNeighborEvents((user,_target,event)=>{delivered.push({user,id:event.id});});

let sequence=0;
const signed=(secret=strangerKey,content='hello '+sequence++):NostrEvent=>
  JSON.parse(JSON.stringify(finalizeEvent({kind:1,created_at:1_700_000_000,content,tags:[]},secret)));
const eventPacket=(event:unknown)=>JSON.stringify(['EVENT','nearby','neighborhood',event]);
const emitPacket=(packet:string,session=sender.session)=>{for(const listener of listeners.onNeighborPacket)listener({session,packet});};
const emitReceipt=(event:string,patch:Partial<NeighborPublished>={})=>{
  for(const listener of listeners.onNeighborPublished)listener({...sender,user:own,wireKey:'nearby',scope:'neighborhood',event,...patch});
};
// Every platform double settles in microtasks, so one macrotask runs the service until it is idle or deliberately held.
const idle=()=>new Promise<void>(resolve=>{setImmediate(resolve);});
const ids=(rows:{id:string}[])=>rows.map(row=>row.id);
const storedIds=()=>disk.raw(NEIGHBOR_DATABASE).prepare("SELECT user,digest FROM neighbor_objects WHERE kind='event' ORDER BY id").all()
  .map(row=>({user:row.user as string,id:row.digest as string}));

function account(user:string) {
  const changes=new Set<()=>void>();
  let active=true;
  const transition:Pick<IdentityTransition,'sessionAuthority'|'subscribe'>={
    sessionAuthority:()=>({user,epoch:0,assertActive(){if(!active)throw Error('STALE');}}),
    subscribe(listener){changes.add(listener);return()=>{changes.delete(listener);};},
  };
  return {
    transition:transition as IdentityTransition,
    replace(){active=false;for(const listener of [...changes])listener();},
  };
}
async function connect(user:string,peers=[sender,bystander]) {
  const identity=account(user);
  beginNeighborPair(identity.transition);
  for(const peer of peers)for(const listener of listeners.onNeighborState) {
    listener({phase:'connected',transport:'bluetooth',...peer,code:'',detail:''});
  }
  await nearbyReady(user);
  return identity;
}
function assertAccepted(events:NostrEvent[],user=own) {
  const expected=events.map(event=>event.id);
  assert.deepEqual(storedIds(),expected.map(id=>({user,id})));
  assert.deepEqual(delivered,expected.map(id=>({user,id})));
  assert.deepEqual(acknowledged,expected.map(id=>({session:sender.session,wireKey:'nearby',scope:'neighborhood',id})));
  assert.deepEqual(forwarded,expected.map(id=>({session:bystander.session,id})));
}
/** Hold the first matching SQL statement after it runs, so a scenario can act while a packet is part-way through. */
function hold(prefix:string) {
  const entered=deferred(),released=deferred();
  disk.onStep=sql=>{
    if(!sql.startsWith(prefix))return;
    disk.onStep=undefined;
    entered.resolve();
    return released.promise;
  };
  return {entered:entered.promise,release:released.resolve};
}

async function forged() {
  await connect(own);
  const event=signed(),other=signed(replacementKey);
  const changed={...event,content:'changed'};
  const flipped=(event.sig[0]==='0'?'1':'0')+event.sig.slice(1);
  const impersonated={...event,pubkey:own};
  const forgeries:Record<string,unknown>={
    'content changed under the original id':changed,
    'content changed and id recomputed':{...changed,id:getEventHash(changed)},
    'one signature digit changed':{...event,sig:flipped},
    'empty signature':{...event,sig:''},
    'zero signature':{...event,sig:'0'.repeat(128)},
    'signature from another event':{...event,sig:other.sig},
    'another author claimed':{...impersonated,id:getEventHash(impersonated)},
    'verification claimed by the sender':{...event,sig:flipped,verified:true},
    'no event':null,
  };
  for(const [name,forgery] of Object.entries(forgeries)) {
    emitPacket(eventPacket(forgery));
    await idle();
    assert.deepEqual([storedIds(),delivered,acknowledged,forwarded],[[],[],[],[]],name);
  }
  // Neither an unknown session nor malformed framing reaches the verifier, even with a genuine event.
  emitPacket(eventPacket(event),'unknown-link');
  for(const packet of ['{','null','[]',JSON.stringify(['EVENT',event]),JSON.stringify(['EVENT','nearby','everyone',event])])emitPacket(packet);
  await idle();
  assertAccepted([]);
  emitPacket(eventPacket(event));
  await idle();
  assertAccepted([event]);
}

async function oversized() {
  await connect(own);
  const over=signed(),largest=signed();
  // Trailing JSON whitespace changes only the size, so the limit alone decides the outcome.
  emitPacket(eventPacket(over).padEnd(32_769));
  await idle();
  assertAccepted([]);
  emitPacket(eventPacket(largest).padEnd(32_768));
  await idle();
  assertAccepted([largest]);

  const receiptOver=signed(ownKey),receiptLargest=signed(ownKey);
  emitReceipt(JSON.stringify(receiptOver).padEnd(65_537));
  await idle();
  assert.deepEqual(ids(storedIds()),[largest.id]);
  emitReceipt(JSON.stringify(receiptLargest).padEnd(65_536));
  await idle();
  assert.deepEqual(ids(storedIds()),[largest.id,receiptLargest.id]);
}

async function queue() {
  await connect(own);
  const burst=Array.from({length:130},()=>signed()),after=signed();
  const held=hold('INSERT INTO neighbor_objects');
  for(const event of burst)emitPacket(eventPacket(event));
  await held.entered;
  // The packet being processed still occupies its place in the 128-packet limit.
  emitPacket(eventPacket(burst[129]!));
  assert.deepEqual(acknowledged,[]);
  held.release();
  await idle();
  const accepted=burst.slice(0,128);
  assertAccepted(accepted);
  emitPacket(eventPacket(after));
  await idle();
  assertAccepted([...accepted,after]);
}

async function author() {
  await connect(own);
  const mine=signed(ownKey),foreign=signed(strangerKey);
  const {sig:_unsigned,...unsigned}=signed(ownKey);
  emitReceipt(JSON.stringify(foreign));
  emitReceipt(JSON.stringify({...unsigned,sig:foreign.sig}));
  const wrong:Partial<NeighborPublished>[]=[
    {user:replacement},{session:'unknown-link'},{peerKey:bystander.peerKey},{wireKey:'c'.repeat(64)},
    {scope:'everyone' as NeighborPublished['scope']},
  ];
  for(const patch of wrong)emitReceipt(JSON.stringify(mine),patch);
  await idle();
  assert.deepEqual([storedIds(),delivered],[[],[]]);
  emitReceipt(JSON.stringify(mine));
  await idle();
  assert.deepEqual(storedIds(),[{user:own,id:mine.id}]);
  assert.deepEqual(delivered,[{user:own,id:mine.id}]);
  // A local publication receipt is a record, not a packet from the peer.
  assert.deepEqual([acknowledged,forwarded],[[],[]]);
}

async function accountStoring() {
  const identity=await connect(own);
  const held=hold('INSERT INTO neighbor_objects');
  emitPacket(eventPacket(signed()));
  emitPacket(eventPacket(signed()));
  await held.entered;
  identity.replace();
  assert.equal(closed,1);
  held.release();
  await idle();
  assertAccepted([]);
}

async function accountReplaced(step:string) {
  await connect(own);
  const held=hold(step);
  emitPacket(eventPacket(signed()));
  emitPacket(eventPacket(signed()));
  await held.entered;
  // The replacement reuses the same peers and link names, so only account binding separates them.
  const connecting=connect(replacement);
  held.release();
  await connecting;
  await idle();
  assertAccepted([]);
  const event=signed();
  emitPacket(eventPacket(event));
  await idle();
  assertAccepted([event],replacement);
}

const scenarios:Record<string,()=>Promise<void>>={
  forged,oversized,queue,author,'account-storing':accountStoring,
  'replaced-reading':()=>accountReplaced('SELECT payload FROM neighbor_accounts'),
  'replaced-storing':()=>accountReplaced('INSERT INTO neighbor_objects'),
};
const mode=process.argv[2]??'';
try {
  const scenario=scenarios[mode];
  assert.ok(scenario,'unknown scenario');
  await scenario();
  console.log('completed '+mode);
} finally {
  metro.deregister();
  await (await getNeighborCatalog()).close();
  disk.cleanup();
}
