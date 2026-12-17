import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {finalizeEvent} from 'nostr-tools/pure';
import {createRelayReadQueue, scheduledPublicationPort} from '../../src/network/relay-read-queue.ts';
import {createNativeRelayQuery} from '../../src/network/native-relay-query.ts';

function hold() {
  let release!: () => void;
  const ready = new Promise<void>(resolve => { release = resolve; });
  return {ready,release};
}
const idle = () => new AbortController().signal;

test('public reads start three peers together, reserve an open slot and wait for the newest result', async () => {
  const queue = createRelayReadQueue();
  const relays = ['wss://a.example.org', 'wss://b.example.org', 'wss://c.example.org'];
  const started: string[] = [];
  const last = hold();
  const key = new Uint8Array(32);
  key[31] = 1;
  const query = createNativeRelayQuery({
    newInstanceId: randomUUID,
    async queryPublishedRelay(_id, url, _wire, sub) {
      started.push(url);
      const index = relays.indexOf(url);
      if (index === 2) await last.ready;
      const event = finalizeEvent({kind: 1, created_at: 100 + index, tags: [], content: String(index)}, key);
      return [JSON.stringify(['EVENT',sub,event]), JSON.stringify(['EOSE',sub])];
    },
    cancelPublishedRelay() {},
  }, () => relays, 3000, {queue});
  let settled = false;
  const read = query.query([{kinds:[1],limit:1}], idle(), () => {}, true).finally(() => {settled = true;});
  const open = queue.run('open', idle(), async () => {started.push('open');});
  assert.deepEqual(started, [...relays, 'open']);
  await open;
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(settled, false);
  last.release();
  assert.deepEqual((await read).map(row => row.event.content), ['2']);
});

test('interactive requests win the next released slot without cancelling active reads', async () => {
  const queue = createRelayReadQueue(), gate = hold(), extra = hold(), order:string[] = [];
  const run = (kind:'open'|'read'|'background', name:string, ready:Promise<void>) =>
    queue.run(kind,idle(),() => { order.push(name); return ready; });
  const tasks = [
    run('background','scan',gate.ready),run('background','scan-2',Promise.resolve()),
    run('read','feed',gate.ready),run('read','feed-2',gate.ready),
    run('read','normal',Promise.resolve()),run('open','tap',extra.ready),run('open','tap-2',Promise.resolve()),
  ];
  assert.deepEqual(order,['scan','feed','feed-2','tap']);
  extra.release();
  await tasks[5];
  assert.deepEqual(order,['scan','feed','feed-2','tap','tap-2']);
  gate.release();
  await Promise.all(tasks);
  assert.deepEqual(order.slice(-2),['normal','scan-2']);
});

test('queued work rechecks authority, expires inside the original deadline and never claims a late transport ticket', async () => {
  const queue=createRelayReadQueue(), gate=hold(), controller=new AbortController();
  const held=Array.from({length:3},()=>queue.run('read',idle(),()=>gate.ready));
  let tickets=0, current=true;
  const query=createNativeRelayQuery({
    newInstanceId(){tickets++;return randomUUID();},
    async queryPublishedRelay(){assert.fail('obsolete read dispatched');},
    cancelPublishedRelay(){assert.fail('no active native ticket');},
  },()=>['wss://relay.example.com'],1000,{queue});
  const filter=[{kinds:[1],limit:1}];
  const obsolete=assert.rejects(query.query(filter,controller.signal,()=>{}));
  controller.abort();
  await obsolete;
  await assert.rejects(query.queryDetailed(filter,idle(),()=>{},{timeoutMs:10}));
  const revoked=assert.rejects(query.query(filter,idle(),()=>{if(!current)throw new Error('revoked');}),/revoked/);
  current=false;
  gate.release();
  await Promise.all([...held,revoked]);
  assert.equal(tickets,0);
});

test('an interrupted publication cannot start late or cancel a different operation', async () => {
  const queue=createRelayReadQueue(), gate=hold(), opened:string[]=[], cancelled:string[]=[];
  const createPort=()=>scheduledPublicationPort({
    newInstanceId:randomUUID,
    async queryPublishedRelay(id){opened.push(id);await gate.ready;return [];},
    cancelPublishedRelay(id){cancelled.push(id);},revokeAllPublishedRelay(){},
  },queue,'open');
  const port=createPort();
  const start=(id:string)=>port.queryPublishedRelay(id,'wss://trusted.example.com','request','sub');
  const running=['a','b','c','d'].map(start);
  const cancelledWait=assert.rejects(start('cancelled'));
  port.cancelPublishedRelay('cancelled');
  const backgrounded=assert.rejects(start('backgrounded'));
  queue.setForeground(false);
  await Promise.all([cancelledWait,backgrounded]);
  await assert.rejects(start('inactive'));
  queue.setForeground(true);
  gate.release();
  await Promise.all(running);
  await assert.rejects(start('stale'));
  await createPort().queryPublishedRelay('new','wss://trusted.example.com','request','sub');
  assert.deepEqual(opened,['a','b','c','d','new']);
  assert.deepEqual(cancelled,['cancelled','backgrounded','inactive','stale']);
});

test('maintenance has its own bounded queue and a failed task releases its slot', async () => {
  const queue=createRelayReadQueue(), gate=hold();
  const held=queue.run('background',idle(),()=>gate.ready);
  const waiting=Array.from({length:4},()=>queue.run('background',idle(),async()=>{}));
  await assert.rejects(queue.run('background',idle(),async()=>{}));
  await assert.rejects(queue.run('open',idle(),()=>{throw new Error('failed');}),/failed/);
  await queue.run('open',idle(),async()=>{});
  gate.release();
  await Promise.all([held,...waiting]);
});

// A virtual native service takes one tick per peer. A future scan producer must submit
// pins serially. This tests actual app-side scheduling, independently of DNS/TLS speed.
for (const pins of [0,1,16,64]) test('two feeds and '+pins+' queued pin checks leave launches responsive',async()=>{
  const queue=createRelayReadQueue();
  let tick=0,peak=0,remaining=pins;
  const completions:Array<()=>void>=[],starts:number[]=[],finishes:number[]=[];
  function peer(kind:'open'|'read'|'background') {
    return queue.run(kind,idle(),()=>new Promise<void>(resolve=>{
      if(kind==='open')starts.push(tick);
      completions.push(()=>{if(kind==='open')finishes.push(tick);resolve();});
      peak=Math.max(peak,completions.length);
    }));
  }
  const scan=(async()=>{while(remaining){await peer('background');remaining--;}})();
  const feeds=[peer('read'),peer('read')];
  const launch=Array.from({length:4},()=>peer('open'));
  for(;tick<80&&completions.length;){
    tick++;
    for(const complete of completions.splice(0))complete();
    await new Promise<void>(resolve=>setImmediate(resolve));
  }
  await Promise.all([scan,...feeds,...launch]);
  assert.equal(remaining,0);
  assert.equal(peak,4);
  assert.equal(starts[0],0);
  assert.equal(finishes[0],1);
  assert.equal(finishes.at(-1),2);
});

test('a removed relay is never dialed from the wait list, even if the original owner remains active',async()=>{
  const queue=createRelayReadQueue(), gate=hold();
  const held=Array.from({length:3},()=>queue.run('read',idle(),()=>gate.ready));
  let relays=['wss://prior.example.org'],tickets=0;
  const query=createNativeRelayQuery({
    newInstanceId(){tickets++;return randomUUID();},
    async queryPublishedRelay(){return [];},
    cancelPublishedRelay(){},
  },()=>relays,1000,{queue});
  const result=assert.rejects(query.query([{kinds:[1],limit:1}],idle(),()=>{}));
  relays=['wss://current.example.org'];
  gate.release();
  await Promise.all([...held,result]);
  assert.equal(tickets,0);
});

test('settings invalidation also blocks subsequent retries of a captured launch',async()=>{
  const queue=createRelayReadQueue(), gate=hold(), calls:string[]=[],cancelled:string[]=[];
  const port=scheduledPublicationPort({
    newInstanceId:randomUUID,
    async queryPublishedRelay(id){calls.push(id);return [];},
    cancelPublishedRelay(id){cancelled.push(id);},revokeAllPublishedRelay(){},
  },queue,'open');
  const held=Array.from({length:4},()=>queue.run('open',idle(),()=>gate.ready));
  const stale=assert.rejects(port.queryPublishedRelay('queued','wss://old.example.org','request','sub'));
  queue.invalidate();
  gate.release();
  await Promise.all([...held,stale]);
  await assert.rejects(port.queryPublishedRelay('retry','wss://old.example.org','request','sub'));
  assert.deepEqual(calls,[]);
  assert.deepEqual(cancelled,['queued','retry']);
});
