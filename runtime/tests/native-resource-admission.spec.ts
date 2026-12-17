import {expect, test} from '@playwright/test';
import {createNativeClient} from '../src/native-client';
import {createNeighborSession} from '../src/neighbor-session';
import {createResourceAdapter} from '../src/resource-adapter';
import type {NappletMessage} from '@kehto/runtime';

function harness(timeouts: Record<string, number> = {}) {
  const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const previousPerformance = Object.getOwnPropertyDescriptor(globalThis, 'performance');
  const timers = new Map<number, {at: number; callback(): void}>();
  let now = 0, timer = 0, receive: ((event: {data: unknown}) => void) | undefined;
  const sent: {sequence: number; deferred?: true; message: string}[] = [];
  let throwId = '', busy = 0;
  Object.defineProperty(globalThis, 'performance', {configurable: true, value: {now: () => now}});
  Object.defineProperty(globalThis, 'window', {configurable: true, value: {
    addEventListener() {}, removeEventListener() {},
    setTimeout(callback: () => void, duration: number) {timers.set(++timer, {at: now + duration, callback}); return timer;},
    clearTimeout(id: number) {timers.delete(id);},
  }});
  const client = createNativeClient({addEventListener(_type, listener) {receive = listener;}, postMessage(raw) {
    const row = JSON.parse(raw); sent.push(row);
    if (JSON.parse(row.message).id === throwId) throw new Error('bridge unavailable');
  }}, 'resource-admission', {requestTimeoutsMs: timeouts, onNeighborBusy: () => { busy++; }});
  const calls = () => sent.map(row => ({...JSON.parse(row.message), deferred: row.deferred, sequence: row.sequence}));
  const reply = (id: string, fields: object = {}, generation = 'resource-admission') => {
    const row = sent.filter(row => JSON.parse(row.message).id === id).at(-1)!;
    const request = JSON.parse(row.message);
    receive!({data: JSON.stringify({type: 'capability.result', sessionId: generation, sequence: row.sequence,
      response: JSON.stringify({type: request.type + '.result', id, ...fields})})});
  };
  const hold = (count = 4) => Array.from({length: count}, (_, index) => client.request({type: 'outbox.query',
    id: 'query-' + index, filters: [{kinds: [1], limit: 1}]} as NappletMessage).catch(() => {}));
  return {client, calls, reply, hold, throwNext(id: string) {throwId = id;}, timers,
    busy: () => busy,
    elapse(duration: number) { now += duration; },
    advance(duration: number) {
      now += duration;
      for (const [id, entry] of [...timers]) if (entry.at <= now && timers.delete(id)) entry.callback();
    },
    restore() {
      client.destroy();
      if (previousWindow) Object.defineProperty(globalThis, 'window', previousWindow); else Reflect.deleteProperty(globalThis, 'window');
      if (previousPerformance) Object.defineProperty(globalThis, 'performance', previousPerformance); else Reflect.deleteProperty(globalThis, 'performance');
    },
  };
}
const message = (id: string) => ({type: 'resource.bytes', id, url: 'blossom:sha256:' + 'a'.repeat(64)}) as NappletMessage;
const flush = async () => {for (let index = 0; index < 12; index++) await Promise.resolve();};

test('Resource bytes and chunks wait behind deferred reads and deliver canonical base64', async () => {
  const h = harness(), replies: any[] = []; let live = true;
  const adapter = createResourceAdapter(h.client, () => () => live);
  try {
    h.hold(); const work = adapter({message: message('image'), send: value => {replies.push(value);}});
    await flush(); expect(h.calls()).toHaveLength(4); expect(replies).toEqual([]);
    h.reply('query-0', {events: []}); expect(h.calls().at(-1).id).toBe('image');
    // More deferred work can arrive between the descriptor and its first chunk.
    const extra = h.client.request({type: 'outbox.query', id: 'extra', filters: [{kinds: [1], limit: 1}]} as NappletMessage).catch(() => {});
    h.reply('image', {transfer: {handle: '00000000-0000-4000-8000-000000000001', length: 7, mime: 'text/plain'}});
    await flush(); expect(h.calls().some(call => call.type === 'resource.__chunk')).toBe(false);
    h.reply('extra', {events: []}); await flush();
    const chunk = h.calls().at(-1); expect(chunk.type).toBe('resource.__chunk');
    h.reply(chunk.id, {base64: btoa('neutral')}); await work; await extra;
    expect(replies).toEqual([{type: 'resource.bytes.result', id: 'image', blob: btoa('neutral'), mime: 'text/plain'}]);
    expect(h.calls().filter(call => call.type.startsWith('resource.')).every(call => call.deferred === undefined)).toBe(true);
    expect(h.calls().map(call => call.sequence)).toEqual(h.calls().map((_, index) => index + 1));
  } finally {live = false; h.restore();}
});

test('queued cancellation never posts the initial request and leaves unrelated FIFO work intact', async () => {
  const h = harness(), replies: any[] = [], adapter = createResourceAdapter(h.client, () => () => true);
  try {
    h.hold(); const cancelled = adapter({message: message('cancelled'), send: value => {replies.push(value);}});
    const next = h.client.request(message('next')).catch(() => {});
    await adapter({message: {type: 'resource.cancel', id: 'cancelled'}, send() {}}); await cancelled;
    h.reply('query-0'); await flush();
    expect(h.calls().filter(call => call.type.startsWith('resource.')).map(call => call.id)).toEqual(['next']);
    expect(replies).toEqual([]); h.reply('next'); await next;
  } finally {h.restore();}
});

test('a cancelled operation removes queued chunks without cancelling another operation', async () => {
  const h = harness();
  try {
    h.hold();
    const chunk = h.client.resourceRequest({type: 'resource.__chunk', id: 'chunk', handle: 'private', offset: 0} as NappletMessage, 'image').catch(() => 'cancelled');
    const other = h.client.request(message('other')).catch(() => {});
    const cancel = h.client.request({type: 'resource.cancel', id: 'image'} as NappletMessage).catch(() => {});
    expect(await chunk).toBe('cancelled'); h.reply('query-0'); await flush();
    expect(h.calls().filter(call => call.type.startsWith('resource.')).map(call => call.id)).toEqual(['other']);
    h.reply('other'); await other; await flush();
    expect(h.calls().at(-1).type).toBe('resource.cancel'); h.reply('image'); await cancel;
    expect(h.calls().some(call => call.id === 'chunk')).toBe(false);
  } finally {h.restore();}
});

test('queued work snapshots its payload, rechecks the recipient, and ignores a stale generation', async () => {
  const h = harness(); let live = true;
  try {
    h.hold(); const captured = message('captured') as any;
    const valid = h.client.resourceRequest(captured, 'captured', () => {if (!live) throw Error('revoked');}).catch(() => 'revoked');
    captured.url = 'https://mutated.invalid';
    const revoked = h.client.resourceRequest(message('revoked'), 'revoked', () => {throw Error('revoked');}).catch(() => 'revoked');
    h.reply('query-0', {}, 'old-generation'); expect(h.calls()).toHaveLength(4);
    h.reply('query-0'); expect(h.calls().at(-1).url).toBe('blossom:sha256:' + 'a'.repeat(64));
    h.reply('captured'); await valid; await flush(); expect(await revoked).toBe('revoked');
    expect(h.calls().some(call => call.id === 'revoked')).toBe(false);
  } finally {live = false; h.restore();}
});

test('queue time consumes the original deadline and timed-out work cannot post later', async () => {
  const h = harness({'resource.bytes': 100});
  try {
    h.hold(); let settled = false;
    const work = h.client.request(message('deadline')).catch(() => {settled = true;});
    h.advance(60); h.reply('query-0'); h.advance(39); await flush(); expect(settled).toBe(false);
    h.advance(1); await work; expect(settled).toBe(true);
    const queued = h.client.request(message('expires-queued')).catch(() => 'expired');
    // Restore four outstanding deferred reads, leaving this second Resource queued.
    h.client.request({type:'outbox.query',id:'later',filters:[{kinds:[1]}]} as NappletMessage).catch(() => {});
    const expires = h.client.request(message('never-posted')).catch(() => 'expired');
    h.advance(100); await queued; expect(await expires).toBe('expired');
    h.reply('later'); expect(h.calls().some(call => call.id === 'never-posted')).toBe(false);
  } finally {h.restore();}
});

test('the Resource queue is finite and destruction releases every queued timer and promise', async () => {
  const h = harness();
  try {
    h.hold(); const waiting = Array.from({length:16}, (_, i) => h.client.request(message('waiting-' + i)).catch(() => 'closed'));
    await expect(h.client.request(message('overflow'))).rejects.toThrow('Native capability unavailable');
    h.client.destroy(); expect(await Promise.all(waiting)).toEqual(Array(16).fill('closed')); expect(h.timers.size).toBe(0);
    await expect(h.client.request(message('after-destroy'))).rejects.toThrow(); expect(h.calls()).toHaveLength(4);
  } finally {h.restore();}
});

test('queued bytes are bounded and cancellation releases their reservation', async () => {
  const h = harness();
  try {
    h.hold(); const large = {...message('large'), padding:'x'.repeat(200 * 1024)} as NappletMessage;
    const work = h.client.request(large).catch(() => {});
    await expect(h.client.request({...message('overflow'), padding:'x'.repeat(60 * 1024)} as NappletMessage)).rejects.toThrow();
    await h.client.request({type:'resource.cancel',id:'large'} as NappletMessage); await work;
    const replacement = h.client.request(large).catch(() => {}); h.client.destroy(); await replacement;
  } finally {h.restore();}
});

test('ordinary four/deferred twelve limits remain and freed or failed slots drain Resource FIFO', async () => {
  const h = harness();
  try {
    h.hold(12); await expect(h.client.request({type:'outbox.query',id:'overflow',filters:[{kinds:[1]}]} as NappletMessage)).rejects.toThrow();
    await expect(h.client.request({type:'storage.get',id:'ordinary',key:'x',scope:'shared'} as NappletMessage)).rejects.toThrow();
    const first = h.client.request(message('first')).catch(() => 'failed'), second = h.client.request(message('second')).catch(() => {});
    h.throwNext('first'); for (let i = 0; i < 9; i++) h.reply('query-' + i);
    expect(await first).toBe('failed'); expect(h.calls().slice(-2).map(call => call.id)).toEqual(['first','second']);
    h.reply('second'); await second; expect(h.calls().slice(0,12).every(call => call.deferred === true)).toBe(true);
  } finally {h.restore();}
});

test('an expiring deferred read releases its slot without restarting the Resource deadline', async () => {
  const h = harness();
  try {
    h.hold(); h.advance(10); let settled = false;
    const work = h.client.request(message('after-timeout')).catch(() => {settled = true;});
    h.advance(26_990); expect(h.calls().at(-1).id).toBe('after-timeout');
    h.advance(9); await flush(); expect(settled).toBe(false);
    h.advance(1); await work; expect(settled).toBe(true);
  } finally {h.restore();}
});

test('duplicate cancellation retains its queued native control after the root descriptor settles', async () => {
  const h = harness();
  try {
    const root = h.client.request(message('image')); h.hold();
    let firstSettled = false;
    const firstCancel = h.client.request({type:'resource.cancel',id:'image'} as NappletMessage).then(() => {firstSettled = true;});
    h.reply('image'); await root; await flush();
    await h.client.request({type:'resource.cancel',id:'image'} as NappletMessage);
    expect(firstSettled).toBe(false); expect(h.calls().filter(call => call.type === 'resource.cancel')).toHaveLength(0);
    h.reply('query-0'); expect(h.calls().at(-1).type).toBe('resource.cancel');
    h.reply('image'); await firstCancel;
    expect(h.calls().filter(call => call.type === 'resource.cancel')).toHaveLength(1);
  } finally {h.restore();}
});

test('writes with a lost native response return an uncertain outcome with original correlation', async () => {
  const h = harness({'storage.set':10, 'relay.publish':10});
  try {
    const storage = h.client.request({type:'storage.set', id:'change', key:'draft', value:'text'});
    const relay = h.client.request({type:'relay.publish', id:'send', event:{kind:1}});
    h.advance(10);
    expect(await storage).toEqual({type:'storage.set.result', id:'change', error:'storage result uncertain'});
    expect(await relay).toEqual({type:'relay.publish.result', id:'send', ok:false, error:'publication result unknown'});
    h.reply('send', {ok:true});
    expect(h.calls()).toHaveLength(2);
  } finally { h.restore(); }
});


// Signing receipts can outlive many neighborhood polls. Test the production
// native client with both native limits full in one document.
test('pending approval receipts leave four ordinary slots for Nearby and resources', async () => {
  const h = harness();
  const request = (type: string, id: string) => h.client.request({type, id} as NappletMessage);
  try {
    const types = ['outbox.publish', 'relay.publish', 'common.follow', 'common.react'];
    const approvals = types.map((type, index) => request(type, 'approval-'+index));
    await expect(request('common.report', 'overflow')).rejects.toThrow('unavailable');
    const reads = ['neighbor.changes', 'neighbor.list', 'neighbor.poll'].map(type => request(type, type));
    const resource = h.client.resourceRequest(message('blob'), 'blob');
    const refresh = request('neighbor.list', 'fifth-read');
    expect(h.calls().map(call => call.id)).toEqual([
      'approval-0', 'approval-1', 'approval-2', 'approval-3',
      'neighbor.changes', 'neighbor.list', 'neighbor.poll', 'blob',
    ]);
    for (const id of ['neighbor.changes', 'neighbor.list', 'neighbor.poll', 'blob']) h.reply(id);
    expect(h.calls().at(-1).id).toBe('fifth-read');
    h.reply('fifth-read', {neighborhoods: []});
    await Promise.all([...reads, resource, refresh]);
    expect(h.client.idleForCheckpoint()).toBe(false);
    h.reply('approval-0', {ok:false, error:'user denied'});
    expect(await approvals[0]).toMatchObject({ok:false, error:'user denied'});
    const replacement = request('common.unfollow', 'replacement');
    for (const id of ['approval-1', 'approval-2', 'approval-3', 'replacement']) h.reply(id, {ok:false});
    await Promise.all([...approvals, replacement]);
    expect(h.client.idleForCheckpoint()).toBe(true);
  } finally { h.restore(); }
});

test('neighbor reads and resources share FIFO order but not cancellation or write admission', async () => {
  const h = harness();
  try {
    h.hold();
    const list = h.client.request({type:'neighbor.list', id:'same'} as NappletMessage);
    const removed = h.client.request(message('same')).catch(() => 'cancelled');
    const resource = h.client.request(message('blob'));
    const peers = h.client.request({type:'neighbor.peers', id:'people', neighborhood:'team'} as NappletMessage);
    await h.client.request({type:'resource.cancel', id:'same'} as NappletMessage);
    expect(await removed).toBe('cancelled');
    await expect(h.client.request({type:'neighbor.leave', id:'write', neighborhood:'team'} as NappletMessage)).rejects.toThrow();
    h.reply('query-0', {}, 'old-generation');
    expect(h.calls()).toHaveLength(4);
    h.reply('query-0');
    expect(h.calls().at(-1)).toMatchObject({type:'neighbor.list', id:'same'});
    h.reply('same', {error:'denied'});
    expect(await list).toMatchObject({id:'same', error:'denied'});
    expect(h.calls().at(-1).id).toBe('blob');
    h.reply('blob');
    expect(h.calls().at(-1)).toMatchObject({type:'neighbor.peers', neighborhood:'team'});
    h.reply('people', {peers:[]});
    await Promise.all([peers, resource]);
    expect(h.calls().slice(4).map(row => row.id)).toEqual(['same', 'blob', 'people']);
    expect(h.busy()).toBe(0);
  } finally { h.restore(); }
});

test('neighbor admission consumes the original read deadline and never posts expired work on resume', async () => {
  const h = harness({'neighbor.info':100});
  try {
    h.hold();
    let expired = false;
    const read = h.client.request({type:'neighbor.info', id:'info'} as NappletMessage).catch(() => {expired = true;});
    h.advance(60);
    h.reply('query-0');
    expect(h.calls().at(-1).id).toBe('info');
    h.advance(39); await flush(); expect(expired).toBe(false);
    h.advance(1); await read; expect(expired).toBe(true);
    h.client.request({type:'neighbor.info', id:'held'} as NappletMessage, undefined, 10_000).catch(() => {});
    const queued = h.client.request({type:'neighbor.list', id:'stale'} as NappletMessage).catch(() => 'expired');
    // A covered document can resume with a native reply ahead of the timer callback.
    h.elapse(4_001);
    h.reply('query-1');
    h.advance(0);
    expect(await queued).toBe('expired');
    expect(h.calls().some(row => row.id === 'stale')).toBe(false);
    expect(h.busy()).toBe(1);
  } finally { h.restore(); }
});

test('neighbor contention expires without a reply, and teardown drops queued work without reporting a denial', async () => {
  const h = harness();
  try {
    h.hold();
    const refresh = (id: string) => h.client.request({type:'neighbor.list', id} as NappletMessage).catch(() => 'closed');
    const blocked = refresh('blocked');
    h.advance(3_999); await flush(); expect(h.busy()).toBe(0);
    h.advance(1); expect(await blocked).toBe('closed'); expect(h.busy()).toBe(1);
    const pending = Array.from({length:16}, (_, i) => refresh('waiting-' + i));
    expect(await refresh('overflow')).toBe('closed');
    expect(h.busy()).toBe(2);
    h.client.destroy();
    expect(await Promise.all(pending)).toEqual(Array(16).fill('closed'));
    expect(h.timers.size).toBe(0);
    h.reply('query-0');
    expect(h.calls()).toHaveLength(4);
    expect(h.busy()).toBe(2);
  } finally { h.restore(); }
});

test('missing grants and a closed neighbor session never post a waiting read', async () => {
  const h = harness(), replies: object[] = [];
  const session = (domains: string[]) => createNeighborSession(domains, h.client.request, value => replies.push(value), () => true);
  try {
    h.hold();
    session([]).receive({type:'neighbor.list', id:'not-granted'});
    expect(replies).toEqual([{type:'neighbor.list.result', id:'not-granted', error:'denied'}]);
    const permitted = session(['neighbor']);
    permitted.receive({type:'hypergolic.neighbor.listen'});
    permitted.receive({type:'hypergolic.neighbor.unlisten'});
    permitted.receive({type:'neighbor.list', id:'former'});
    permitted.close();
    h.reply('query-0');
    await flush();
    expect(h.calls()).toHaveLength(4);
    expect(replies).toHaveLength(1);
    expect(h.busy()).toBe(0);
  } finally { h.restore(); }
});

const room = 'neighborhood://' + 'c'.repeat(64);
const relayStart = (id: string) => ({type: 'relay.subscribe', id, subId: 'same', filters: [{kinds: [1]}], relay: room});
const relayEnd = {type: 'relay.close', id: 'end', subId: 'same'};

test('a full read queue cannot strand the three kinds of neighborhood cleanup', async () => {
  const h = harness();
  const session = createNeighborSession(['neighbor','relay','outbox'], h.client.request, () => {}, () => true);
  try {
    session.receive({type:'hypergolic.neighbor.listen'});
    session.receive(relayStart('begin'));
    session.receive({type:'outbox.subscribe',id:'sub',subId:'same',filters:[{kinds:[1]}],options:{relays:[room]}});
    const [watch, relay, outbox] = h.calls();
    h.reply(relay.id, {events:[]});
    h.reply(outbox.id, {events:[]});
    await flush();
    expect(h.calls().slice(3).map(r => r.type).sort()).toEqual(['neighbor.outboxPoll','neighbor.poll']);
    h.hold(1);
    const waiting = Array.from({length:16}, (_,i) => h.client.request(message('read-'+i)).catch(() => {}));
    session.receive(relayEnd);
    session.receive({type:'outbox.close',id:'stop',subId:'same'});
    session.receive({type:'hypergolic.neighbor.unlisten'});
    expect(h.calls()).toHaveLength(6);
    h.reply('query-0');
    const close = h.calls().at(-1);
    expect(close).toMatchObject({type:'neighbor.close',subId:relay.subId});
    h.reply(close.id);
    const stop = h.calls().at(-1);
    expect(stop).toMatchObject({type:'neighbor.outboxClose',token:outbox.token});
    h.reply(stop.id);
    const unwatch = h.calls().at(-1);
    expect(unwatch).toMatchObject({type:'neighbor.unwatch',listener:watch.listener});
    h.reply(unwatch.id);
    expect(h.calls().at(-1).id).toBe('read-0');
    expect(h.calls().map(r => r.sequence)).toEqual([1,2,3,4,5,6,7,8,9,10]);
    h.client.destroy();
    await Promise.all(waiting);
    expect(h.timers.size).toBe(0);
  } finally {session.close(); h.restore();}
});

test('a late close or poll cannot affect a replacement using the same guest id', async () => {
  const h = harness(), delivered: object[] = [];
  const session = createNeighborSession(['neighbor','relay'], h.client.request, row => delivered.push(row), () => true);
  try {
    session.receive(relayStart('first'));
    h.reply('first', {events:[]});
    await flush();
    const [first, poll] = h.calls();
    session.receive(relayEnd);
    const oldClose = h.calls().at(-1);
    session.receive(relayStart('second'));
    const second = h.calls().at(-1);
    expect(second.subId).not.toBe(first.subId);
    expect(oldClose.subId).toBe(first.subId);
    expect(poll.subId).toBe(first.subId);
    h.reply('second', {events:[]});
    await flush();
    h.reply(oldClose.id);
    h.reply(poll.id, {error:'revoked'});
    await flush();
    expect(h.calls().at(-1)).toMatchObject({type:'neighbor.poll',subId:second.subId});
    expect(delivered).toEqual(Array(2).fill({type:'relay.eose',subId:'same'}));
    session.receive(relayEnd);
    expect(h.calls().at(-1)).toMatchObject({type:'neighbor.close',subId:second.subId});
  } finally {session.close(); h.restore();}
});

test('failed starts cannot crowd out cleanup, and destruction cancels undelivered controls', async () => {
  const h = harness();
  const session = createNeighborSession(['neighbor','relay'], h.client.request, () => {}, () => true);
  try {
    session.receive(relayStart('first'));
    const first = h.calls()[0];
    h.hold(3);
    for (let n = 0; n < 32; n++) {
      session.receive({...relayStart('blocked-'+n),subId:'other'});
      await flush();
    }
    session.receive(relayEnd);
    h.elapse(4_001);
    h.reply('query-0');
    expect(h.calls().at(-1)).toMatchObject({type:'neighbor.close',subId:first.subId});
    h.reply('first',{events:[]});
    await flush();
    expect(h.calls()).toHaveLength(5);
    session.receive(relayStart('next'));
    session.receive(relayEnd);
    expect(h.calls()).toHaveLength(6);
    h.client.destroy();
    h.reply('query-1');
    await flush();
    expect(h.calls()).toHaveLength(6);
    expect(h.timers.size).toBe(0);
  } finally {session.close(); h.restore();}
});

test('all seven owners can retire during a burst and a receipt timeout releases cleanup capacity', async () => {
  const h = harness();
  const request = (type:string, id:string, fields:object) =>
    h.client.request({type,id,...fields} as NappletMessage);
  const handles: [string,string,object][] = [['neighbor.changes','neighbor.unwatch',{listener:'watch'}]];
  for (let n = 0; n < 3; n++) {
    handles.push(['neighbor.subscribe','neighbor.close',{subId:'relay-'+n}],
      ['neighbor.outboxStart','neighbor.outboxClose',{token:'outbox-'+n}]);
  }
  try {
    for (const [type,,fields] of handles) {
      const start = request(type,'open',fields);
      h.reply('open',{events:[]});
      await start;
    }
    h.hold();
    const pending = handles.map(([,type,fields],i) => request(type,'close-'+i,fields));
    expect(h.calls()).toHaveLength(11);
    h.advance(27_000);
    expect(h.calls()).toHaveLength(15);
    for (const [i,[,type,fields]] of handles.entries()) {
      const id = 'close-'+i;
      expect(h.calls()[11+i]).toMatchObject({id,type,...fields});
      h.reply(id);
    }
    await Promise.all(pending);
    expect(h.calls()).toHaveLength(18);
    expect(h.client.idleForCheckpoint()).toBe(true);
    expect(h.timers.size).toBe(0);
  } finally {h.restore();}
});
