import {createHash,randomBytes} from 'node:crypto';
import {test, expect, type Page, type Frame} from './published-wire';
import {tracePort} from './port-trace';
import {createNeighborCatalog} from '../../src/neighbor/catalog.ts';
import {openCatalogStorage} from '../../src/neighbor/catalog-storage.ts';
import {neighborReview} from '../../src/neighbor/management-review.ts';
import {runNeighborOperation} from '../../src/neighbor/guest-operations.ts';
import {parseNeighborRequest} from '../../src/neighbor/wire.ts';
import {NeighborOutboxReads} from '../../src/neighbor/outbox-reads.ts';
import {parseRelaySubscribe} from '../../src/network/relay-subscription-contract.ts';
import {NeighborChanges} from '../../src/neighbor/change-feed.ts';
import {DiskSQLite,registration} from '../../tests/storage/harness.ts';
import type {NativeRegistration} from '../../src/runtime/capability-protocol.ts';

const generation='12345678-1234-4234-8234-123456789abc';
const sha=(value:string)=>createHash('sha256').update(value).digest('hex');
const nonce=()=>randomBytes(32).toString('hex');
const origin:NativeRegistration={...registration(),sessionId:'neighbor-test',generation,epoch:1,fixture:'published',
  domains:['neighbor','outbox','relay']};
const scope=registration(origin);
type Row=Record<string,unknown>&{type:string;id:string};
type ArtifactReply=(row:Row)=>Promise<object|null>;
type Room={id:string;address:string;name:string;offer?:Record<string,boolean>};
type Peer={id:string;address:string;name:string};
const operations=['info','list','peers','create','invite','leave','setOffer','mute'];

async function open(page:Page, dispatch:ArtifactReply, format:'nip-5d'|'path'='nip-5d', domains=origin.domains) {
  const html='<!doctype html><html><head><title>Neighbor check</title></head><body>Neighbor check</body></html>';
  const htmlHash=sha(html);
  await page.exposeFunction('neighborOperation',dispatch);
  await page.addInitScript(({generation,html,metadata})=>{
    if(window!==top)return;
    const listeners=new Set<(event:{data:string})=>void>();
    const bytes=new TextEncoder().encode(html);
    const send=(data:string)=>{for(const callback of listeners)callback({data});};
    Object.assign(window,{HypergolicHost:{
      addEventListener:(_:string,callback:(event:{data:string})=>void)=>listeners.add(callback),
      removeEventListener:(_:string,callback:(event:{data:string})=>void)=>listeners.delete(callback),
      postMessage(raw:string){
        const envelope=JSON.parse(raw);
        if(envelope.type==='artifact.read') {
          send(window.nativeMessage({type:'artifact.chunk',sessionId:generation,sequence:envelope.sequence,
            ...window.publishedPart(bytes,envelope.sequence),...metadata}));
        }
        if(envelope.type==='capability'){
          const request=JSON.parse(envelope.message);
          void (window as any).neighborOperation(request).then((fields:object|null)=>{
            send(JSON.stringify({type:'capability.result',sessionId:generation,sequence:envelope.sequence,
              response:fields===null ? null : JSON.stringify({...fields,id:request.id,type:request.type+'.result'})}));
          });
        }
      },
    }});
  },{generation,html,metadata:{publisher:origin.publisher,appId:origin.appId,eventId:'a'.repeat(64),
    htmlHash,version:sha(htmlHash+' /index.html\n'),...(format==='nip-5d'?{manifestFormat:format}:{}),domains}});
  await page.goto('/assets/runtime/index.html?sessionId='+generation+'&source=published');
  await expect(page.frameLocator('#napplet').locator('body')).toHaveText('Neighbor check');
  const frame=page.frames().find(frame=>frame.parentFrame()===page.mainFrame())!;
  await frame.evaluate(()=> (window as any).napplet.shell.ready());
  return frame;
}
function call<T>(guest:Frame,name:string,...args:unknown[]):Promise<T>{
  return guest.evaluate(async({name,args})=>(window as any).napplet.neighbor[name](...args),{name,args});
}
async function confirm<T>(operation:Promise<T>,title:string,selection:readonly string[]|null){
  // Observe rejection immediately when exercising a declined prompt.
  const outcome=operation.then(value=>({value}),error=>({error}));
  await expect.poll(()=>neighborReview.snapshot()?.title).toBe(title);
  const prompt=neighborReview.snapshot()!;
  expect(prompt.origin.appId).toBe(origin.appId);
  prompt.finish(selection);
  const result=await outcome;
  return {prompt,...result};
}
test('path manifests keep their existing window SDK and project only granted Neighbor methods',async({page})=>{
  const calls:string[]=[];
  const room={id:'test-room',name:'test',address:'neighborhood://'+'1'.repeat(64)};
  const guest=await open(page,async row=>{
    calls.push(row.type);
    if (row.type==='neighbor.info') return {info:{features:['nearby'],services:[]}};
    if (row.type==='neighbor.list') return {neighborhoods:[room]};
    return {error:'unsupported'};
  },'path');
  const api=await guest.evaluate(() => {
    const {neighbor,shell,relay,outbox}=(window as any).napplet;
    return {granted:shell.supports('neighbor'),methods:Object.keys(neighbor).sort(),
      relay:typeof relay.subscribe,outbox:typeof outbox.publish};
  });
  expect(api).toEqual({granted:true,methods:[...operations,'onEvent'].sort(),relay:'function',outbox:'function'});
  expect(await call(guest,'info')).toEqual({features:['nearby'],services:[]});
  expect(await call(guest,'list')).toEqual([room]);
  expect(calls).toEqual(['neighbor.info','neighbor.list']);
});

for (const revoke of [false, true]) {
  test(`room change callbacks share a fresh list read after ${revoke ? 'revocation' : 'a membership change'}`,async ({page})=>{
    let granted = true;
    let firstReply: ((value: object) => void) | undefined;
    let reads = 0;
    const guest = await open(page,async row=>{
      if (row.type !== 'neighbor.list') return {};
      reads++;
      if (reads === 1) return new Promise<object>(resolve=>{firstReply = resolve;});
      return granted ? {neighborhoods:[{name:'after'}]} : null;
    });
    const result = guest.evaluate(async ()=>{
      const neighbor = (window as any).napplet.neighbor;
      const replies = Array.from({length:6},()=>neighbor.list().catch((error:Error)=>error.message));
      const values = await Promise.all(replies);
      if (Array.isArray(values[1])) values[1][0].name = 'edited by one caller';
      return values;
    });
    await expect.poll(()=>Boolean(firstReply)).toBe(true);
    granted = !revoke;
    firstReply!({neighborhoods:[{name:'before'}]});
    const values = await result;
    expect(reads).toBe(2);
    expect(values[0]).toEqual([{name:'before'}]);
    expect(values[1]).toEqual(revoke ? 'denied' : [{name:'edited by one caller'}]);
    for (const value of values.slice(2)) expect(value).toEqual(revoke ? 'denied' : [{name:'after'}]);
  });
}

test('a published guest can refresh its rooms while a change listener and three subscriptions hold all slots', async ({page}) => {
  await tracePort(page, ['neighbor.list', 'neighbor.list.result', 'relay.closed']);
  const calls: string[] = [];
  const first = Promise.withResolvers<void>(), rest = Promise.withResolvers<void>();
  const rooms = ['a', 'b', 'c'].map(id => ({id, address: 'neighborhood://' + id.repeat(64), name: id}));
  const guest = await open(page, async row => {
    calls.push(row.type);
    if (row.type === 'neighbor.list') return {neighborhoods: rooms};
    if (row.type === 'neighbor.subscribe') return {events: []};
    if (row.type === 'neighbor.poll' || row.type === 'neighbor.changes') {
      const firstPoll = row.type === 'neighbor.poll' && calls.filter(type => type === row.type).length === 1;
      await (firstPoll ? first : rest).promise;
      return {events: []};
    }
    return {};
  });
  try {
    await guest.evaluate(rooms => {
      const {neighbor, relay} = (window as any).napplet;
      neighbor.onEvent(() => {});
      for (const room of rooms) relay.subscribe({kinds: [1]}, () => {}, () => {}, {relay: room.address});
    }, rooms);
    await expect.poll(() => calls.filter(type => type === 'neighbor.poll')).toHaveLength(3);
    expect(calls).toContain('neighbor.changes');
    const result = call<Room[]>(guest, 'list').catch(error => error.message);
    await expect.poll(() => page.evaluate(() => (window as any).portTrace.requests.length)).toBe(1);
    expect(calls).not.toContain('neighbor.list');
    expect(await page.evaluate(() => (window as any).portTrace.replies)).toEqual([]);
    first.resolve();
    expect(await result).toEqual(rooms);
    expect(calls.filter(type => type === 'neighbor.list')).toHaveLength(1);
    expect(await page.evaluate(() => (window as any).portTrace.replies.map((reply: Row) => reply.type)))
      .toEqual(['neighbor.list.result']);
  } finally {
    first.resolve();
    rest.resolve();
  }
});

test('path manifest without Neighbor permission keeps the namespace unavailable',async({page})=>{
  const calls:string[]=[];
  const guest=await open(page,async row=>{calls.push(row.type);return {};},'path',['relay']);
  const result=await guest.evaluate(()=>{
    const api=(window as any).napplet;
    return {reported:api.shell.supports('neighbor'),method:typeof api.neighbor?.info,relay:typeof api.relay.subscribe};
  });
  expect(result).toEqual({reported:false,method:'undefined',relay:'function'});
  expect(calls).toEqual([]);
});

test('published SDK performs eight Neighbor operations against trusted review and account-scoped SQLite',async({page})=>{
  const disk=new DiskSQLite();
  const catalog=createNeighborCatalog(await openCatalogStorage(disk,'ios',nonce),async s=>sha(s),nonce);
  const requests:Row[]=[];
  try {
    await catalog.setLink(scope,'first','proximity','Android phone',{session:'r'});
    await catalog.setLink(scope,'second','proximity','iOS phone',{session:'i'});
    await tracePort(page,operations.map(type=>'neighbor.'+type+'.result'));
    const guest=await open(page,async row=>{
      requests.push(row);
      try{return await runNeighborOperation(catalog,parseNeighborRequest(row),origin,scope,'Neighbor check');}
      catch(error){return {error:(error as Error).message};}
    });
    const info=await call<{features:string[];services:string[]}>(guest,'info');
    expect(info.features.sort()).toEqual(['create','invite','leave','mute','napplet-updates','nearby','offer']);
    expect(info.services).toEqual([]);
    const [nearby]=await call<Room[]>(guest,'list');
    const peers=await call<Peer[]>(guest,'peers',nearby!.id);
    expect(peers.map(peer=>peer.name)).toEqual(['Android phone','iOS phone']);
    expect(peers[0]!.address).toMatch(/^neighborhood:\/\/[a-f0-9]{64}$/);
    const declined=await confirm(call(guest,'create',{name:'Cancelled'}),'Create neighborhood',null);
    expect(String('error' in declined && declined.error)).toContain('cancelled');
    expect((await call<Room[]>(guest,'list')).map(room=>room.name)).toEqual(['nearby']);
    const created=await confirm(call<Room>(guest,'create',{name:'Game night'}),'Create neighborhood',[]);
    if(!('value' in created))throw created.error;
    const room=created.value;
    expect(room.name).toBe('Game night');
    expect(await call<Peer[]>(guest,'peers',room.id)).toEqual([]);
    const allowed={...room.offer!,blobRead:true};
    const deniedOffer=await confirm(call(guest,'setOffer',room.id,allowed),'Change sharing?',null);
    expect(String('error' in deniedOffer && deniedOffer.error)).toContain('cancelled');
    expect((await call<Room[]>(guest,'list')).find(n=>n.id===room.id)?.offer).toEqual(room.offer);
    const savedOffer=await confirm(call(guest,'setOffer',room.id,allowed),'Change sharing?',[]);
    expect(savedOffer).toHaveProperty('value',allowed);
    const ids=peers.map(p=>p.id);
    const cancelled=await confirm(call(guest,'invite',room.id,ids),'Invite peers',null);
    expect(cancelled).toHaveProperty('value',{status:'cancelled'});
    const invite=await confirm(call(guest,'invite',room.id,ids),'Invite peers',[ids[1]!]);
    expect(invite.prompt.choices).toEqual(peers.map(peer=>({id:peer.id,name:peer.name,selected:true})));
    expect(invite).toHaveProperty('value',{status:'sent',count:1});
    expect((await catalog.pendingForPeer(scope,'first','r')).invitations).toHaveLength(0);
    expect((await catalog.pendingForPeer(scope,'second','i')).invitations).toHaveLength(1);
    await expect(call(guest,'invite',room.id,['unknown'])).rejects.toThrow('not found');
    expect(neighborReview.snapshot()).toBeNull();
    const author='c'.repeat(64);
    expect(await call(guest,'mute',room.id,author,true)).toBeUndefined();
    expect((await catalog.resolve(scope,room.address)).muted).toEqual([author]);
    expect((await catalog.resolve(scope,nearby!.address)).muted).toEqual([]);
    expect(await call(guest,'mute',room.id,author,false)).toBeUndefined();
    expect((await catalog.resolve(scope,room.address)).muted).toEqual([]);
    const stay=await confirm(call(guest,'leave',room.id),'Leave neighborhood?',null);
    expect(String('error' in stay && stay.error)).toContain('cancelled');
    expect((await call<Room[]>(guest,'list')).map(n=>n.name)).toContain('Game night');
    const left=await confirm(call(guest,'leave',room.id),'Leave neighborhood?',[]);
    expect(left).toHaveProperty('value',undefined);
    expect((await call<Room[]>(guest,'list')).map(room=>room.name)).toEqual(['nearby']);
    const replies=await page.evaluate(()=>(window as any).portTrace.replies.map((r:any)=>[r.type,r.id]));
    expect(replies).toEqual(requests.map(row=>[row.type+'.result',row.id]));
    expect(new Set(requests.map(r=>r.type))).toEqual(new Set(operations.map(op=>'neighbor.'+op)));
  }finally{neighborReview.snapshot()?.finish(null);await catalog.close();disk.cleanup();}
});

for (const format of ['nip-5d','path'] as const) test(`same SDK handler can subscribe twice and receive one coalesced change per live handle on ${format}`,async({page})=>{
  let publish!:(event:any)=>void, release!:()=>void, watched=0, unwatched=0;
  const gate=new Promise<void>(resolve=>{release=resolve;});
  const feed=new NeighborChanges(handler=>{publish=handler;return ()=>{};});
  try{
    const guest=await open(page,async row=>{
      if(row.type==='neighbor.unwatch'){unwatched++;feed.close();return {};}
      if(row.type!=='neighbor.changes')return {error:'invalid'};
      watched++;await gate;
      try {return {events:await feed.next(()=>{})};} catch {return {error:'denied'};}
    },format);
    await guest.evaluate(()=>{
      const state=Object.assign(window,{updates:[] as unknown[]}), handler=(e:unknown)=>state.updates.push(e);
      const api=(window as any).napplet.neighbor;
      Object.assign(window,{first:api.onEvent(handler),second:api.onEvent(handler)});
    });
    await expect.poll(()=>watched).toBe(1);
    await guest.evaluate(()=>window.postMessage({type:'neighbor.event',event:{type:'forged'}},'*'));
    expect(await guest.evaluate(()=>(window as any).updates)).toEqual([]);
    const a={type:'neighborhood',neighborhood:'room',change:'changed'};
    const b={type:'peer',neighborhood:'room',peer:'p',change:'reachable'};
    publish(a);publish(a);publish(b);release();
    const observed=()=>guest.evaluate(()=>(window as any).updates);
    await expect.poll(observed).toEqual([a,a,b,b]);
    await guest.evaluate(()=>(window as any).first.close());
    expect(unwatched).toBe(0);
    publish(a);await expect.poll(observed).toEqual([a,a,b,b,a]);
    await guest.evaluate(()=>{(window as any).second.close();(window as any).second.close();});
    await expect.poll(()=>unwatched).toBe(1);
    publish(b);expect(await observed()).toEqual([a,a,b,b,a]);
  }finally{release();feed.close();}
});

for (const expiry of ['native-start','native-poll','left-room'] as const) test(`both SDK subscriptions receive the owning domain’s revoked close on ${expiry}`,async({page})=>{
  const calls:string[]=[];
  await tracePort(page,['outbox.closed','relay.closed']);
  const guest=await open(page,async row=>{
    calls.push(row.type);
    if(row.type==='neighbor.subscribe' || row.type==='neighbor.outboxStart')return expiry==='native-start' ? null : {events:[]};
    if(row.type==='neighbor.poll' || row.type==='neighbor.outboxPoll')return expiry==='native-poll' ? null : {error:'revoked'};
    return {};
  });
  await guest.evaluate(address=>{
    const {outbox,relay}=(window as any).napplet;
    Object.assign(window,{outboxReason:'',events:0,eose:false});
    const data=()=>{(window as any).events++;};
    outbox.subscribe({kinds:[1]},{relays:[address]}).on('closed',(reason:string)=>{(window as any).outboxReason=reason;});
    relay.subscribe({kinds:[1]},data,()=>{(window as any).eose=true;},{relay:address});
  },'neighborhood://'+'0'.repeat(64));
  await expect.poll(()=>page.evaluate(()=>(window as any).portTrace.replies.map((r:any)=>[r.type,r.reason]).sort())).toEqual([
    ['outbox.closed','revoked'],['relay.closed','revoked']]);
  expect(await guest.evaluate(()=>[(window as any).outboxReason,(window as any).events,(window as any).eose])).toEqual(['revoked',0,expiry!=='native-start']);
  await expect.poll(()=>calls.includes('neighbor.close') && calls.includes('neighbor.outboxClose')).toBe(true);
  expect(calls.every(type=>type.startsWith('neighbor.'))).toBe(true);
});

test('leaving during the initial peer replay closes both owning SDK domains before any event or EOSE',async({page})=>{
  const disk=new DiskSQLite();
  const catalog=createNeighborCatalog(await openCatalogStorage(disk,'ios',nonce),async text=>sha(text),nonce);
  let pending=0,complete!:()=>void;
  const gate=new Promise<void>(resolve=>{complete=resolve;});
  const pull=async()=>{pending++;await gate;return [];};
  const relay=new NeighborOutboxReads(pull),outbox=new NeighborOutboxReads(pull);
  try{
    await catalog.setLink(scope,'remote','proximity','Peer',{session:'peer-session'});
    const [room]=await catalog.list(scope);
    await tracePort(page,['outbox.closed','relay.closed','outbox.event','relay.event','relay.eose']);
    const guest=await open(page,async row=>{
      try{
        if(row.type.startsWith('neighbor.outbox'))return await outbox.dispatch(catalog,scope,row,scope.assertActive);
        if(row.type==='neighbor.close')return relay.stop(String(row.subId));
        if(row.type==='neighbor.subscribe'){
          const {filters,subId}=parseRelaySubscribe({type:'relay.subscribe',id:row.id,filters:row.filters,subId:row.subId});
          return await relay.subscribe(catalog,scope,subId,filters,[String(row.address)],50,scope.assertActive);
        }
        return {error:'invalid'};
      }catch(error){return {error:(error as Error).message};}
    });
    const subscribe=(address:string)=>guest.evaluate(address=>{
      const api=(window as any).napplet;
      api.outbox.subscribe({kinds:[1]},{relays:[address]});
      api.relay.subscribe({kinds:[1]},()=>{},()=>{},{relay:address});
    },address);
    const observed=()=>page.evaluate(()=>(window as any).portTrace.replies.map((r:any)=>[r.type,r.reason]).sort());
    await subscribe('neighborhood://'+'f'.repeat(64));
    await expect.poll(observed).toEqual([['outbox.closed','nearby subscription unavailable'],['relay.closed','nearby subscription unavailable']]);
    expect(pending).toBe(0);
    await page.evaluate(()=>{(window as any).portTrace.replies.length=0;});
    await subscribe(room!.address);
    await expect.poll(()=>pending).toBe(2);
    await catalog.leave(scope,room!.id);
    complete();
    await expect.poll(observed).toEqual([['outbox.closed','revoked'],['relay.closed','revoked']]);
  }finally{complete();relay.close();outbox.close();await catalog.close();disk.cleanup();}
});

test('a published guest releases all neighborhood handles after closing under full load', async ({page}) => {
  const controls = ['relay.close','outbox.close','hypergolic.neighbor.unlisten'];
  await tracePort(page, controls);
  const gate = Promise.withResolvers<void>();
  let held = 0;
  const opened: unknown[] = [], closed: unknown[] = [];
  const guest = await open(page, async row => {
    const handle = row.subId ?? row.token ?? row.listener;
    if (['neighbor.subscribe','neighbor.outboxStart','neighbor.changes'].includes(row.type)) opened.push(handle);
    if (['neighbor.poll','neighbor.outboxPoll','neighbor.changes'].includes(row.type)) {
      held++;
      await gate.promise;
    }
    if (['neighbor.close','neighbor.outboxClose','neighbor.unwatch'].includes(row.type)) closed.push(handle);
    return {events:[]};
  });
  try {
    await guest.evaluate(address => {
      const {neighbor, relay, outbox} = (window as any).napplet;
      (window as any).handles = [
        neighbor.onEvent(() => {}),
        relay.subscribe({kinds:[1]}, () => {}, () => {}, {relay:address}),
        relay.subscribe({kinds:[2]}, () => {}, () => {}, {relay:address}),
        outbox.subscribe({kinds:[1]}, {relays:[address]}),
      ];
    }, 'neighborhood://' + 'c'.repeat(64));
    await expect.poll(() => held).toBe(4);
    await guest.evaluate(() => { for (const handle of (window as any).handles) handle.close(); });
    await expect.poll(() => page.evaluate(() => (window as any).portTrace.requests.length)).toBe(4);
    expect(closed).toHaveLength(0);
    gate.resolve();
    await expect.poll(() => closed.length).toBe(4);
    expect(new Set(opened).size).toBe(4);
    expect(closed.sort()).toEqual(opened.sort());
  } finally {gate.resolve();}
});
