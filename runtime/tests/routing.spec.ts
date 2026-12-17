import {test,expect,type Page} from '@playwright/test';
import {tracePort} from './port-trace';
import {createIncLimitReceiver} from '../src/routing-adapter';
// Browser transport doubles verify shipped SDK/adapters; they are not native workflow proof.
async function open(page: Page) {
  await page.addInitScript(() => {
    if (window !== window.top) return;
    const root = window as any, listeners = new Set<(event: {data: string}) => void>();
    const state = {calls: [] as any[], sequences: [] as number[], acks: [] as any[], delivery: 0, mode: 'normal'};
    root.routingNative = state;
    root.routingPush = (message: any, generation = 'routing-browser') => {
      const raw = JSON.stringify({type: 'routing.event', sessionId: generation, delivery: ++state.delivery, response: JSON.stringify(message)});
      listeners.forEach(listener => listener({data: raw}));
    };
    root.HypergolicHost = {
      addEventListener: (_: string, listener: any) => listeners.add(listener), removeEventListener: (_: string, listener: any) => listeners.delete(listener),
      postMessage(raw: string) {
        const envelope = JSON.parse(raw);
        if (envelope.type === 'routing-ack') {state.acks.push(envelope); state.sequences.push(envelope.sequence); return;}
        if (envelope.type !== 'capability') return;
        state.sequences.push(envelope.sequence);
        const wrapper = JSON.parse(envelope.message); if (wrapper.type !== 'routing.call') throw Error('Unexpected transport');
        const message = wrapper.message; state.calls.push(message);
        const handler = state.mode==='snapshot' ? {id:' snapshot:'+'2'.repeat(64),contracts:[{convention:'napplet:note/open',params:[]}]} : {dTag:'native-bound-handler'};
        const available = {archetype: 'note', available: true, candidates: [{...handler, title: 'Handler', actions: ['open'], conventions: ['napplet:note/open'], isDefault: false}], hasDefault: false};
        let response: any = null;
        if (message.type === 'intent.available') response = {type: message.type + '.result', id: message.id, availability: available};
        if (message.type === 'intent.handlers') response = {type: message.type + '.result', id: message.id, handlers: [available]};
        if (message.type === 'intent.invoke') response = {type: message.type + '.result', id: message.id, result: {ok: true, handled: true, archetype: message.request.archetype, action: message.request.action, handler: state.mode==='snapshot'?message.request.handler:'native-bound-handler', windowId: 'actual-native-target', convention: message.request.convention}};
        if (message.type === 'inc.subscribe') response = {type: message.type + '.result', id: message.id, ...(state.mode === 'deny' ? {error: 'user denied'} : {})};
        if (message.type === 'inc.channel.open') response = {type: 'inc.channel.open.result', id: message.id, channelId: 'native-channel', peer: message.target};
        const result = {type: 'routing.call.result', id: wrapper.id, response};
        if (state.mode === 'wrong-id') result.id = 'forged-wrapper';
        const data = JSON.stringify({type: 'capability.result', sessionId: envelope.sessionId, sequence: envelope.sequence, response: state.mode === 'revoked' ? null : JSON.stringify(result)});
        listeners.forEach(listener => listener({data}));
      },
    };
  });
  await page.goto('/assets/runtime/index.html?sessionId=routing-browser&fixture=routing-lab');
  const guest = page.frameLocator('#napplet'); await expect(guest.locator('#lab')).toHaveAttribute('data-ready', 'true');
  await expect.poll(() => page.evaluate(() => (window as any).routingNative.calls.some((value: any) => value.type === 'routing.__register'))).toBe(true);
  return guest;
}
test('genuine SDK catalog availability and dispatch use the whole native routing operation', async ({page}) => {
  const guest = await open(page); await guest.locator('#available').click(); await expect(guest.locator('#availability')).toContainText('native-bound-handler');
  await guest.locator('#invoke').click(); await expect(guest.locator('#intent-status')).toHaveText('Dispatch accepted.');
  const calls = await page.evaluate(() => (window as any).routingNative.calls);
  const invoke = calls.find((value: any) => value.type === 'intent.invoke');
  expect(invoke.request.payload).toEqual({text: 'routing tracer + ⚡', nested: [null, false, 3]});
  expect(invoke.request.behavior).toEqual({focus: true, newWindow: false});
  expect(Object.keys(invoke).sort()).toEqual(['id', 'request', 'type']);
});
test('snapshot catalog candidates retain the opaque ID without a fabricated dTag',async({page})=>{
  await open(page);
  await page.evaluate(()=>{(window as any).routingNative.mode='snapshot';});
  const frame=page.frames().find(value=>value.parentFrame()===page.mainFrame())!;
  const {availability,result}=await frame.evaluate(async()=>{
    const intent=(window as any).napplet.intent;
    const availability=await intent.available('note');
    return {availability,result:await intent.invoke('napplet:note/open',{handler:availability.candidates[0].id})};
  });
  const id=' snapshot:'+'2'.repeat(64);
  expect(availability.candidates).toEqual([{id:' snapshot:'+'2'.repeat(64),title:'Handler',actions:['open'],
    conventions:['napplet:note/open'],contracts:[{convention:'napplet:note/open',params:[]}],isDefault:false}]);
  expect(result.handler).toBe(id);
  expect(await page.evaluate(()=>(window as any).routingNative.calls.find((call:any)=>call.type==='intent.invoke').request.handler)).toBe(id);
});
test('genuine SDK topic subscription receives canonical native-attested events and acknowledges privately', async ({page}) => {
  const guest = await open(page); await guest.locator('#subscribe').click();
  await expect.poll(() => page.evaluate(() => (window as any).routingNative.calls.some((value: any) => value.type === 'inc.subscribe'))).toBe(true);
  await page.evaluate(() => (window as any).routingPush({type: 'inc.event', topic: 'napplet:note/open', sender: 'actual-peer', payload: {literal: '+', nested: [null, false, 7]}}));
  await expect(guest.locator('#topic-events')).toContainText('actual-peer');
  await expect(guest.locator('#topic-events')).toContainText('"nested":[null,false,7]');
  await expect.poll(() => page.evaluate(() => (window as any).routingNative.acks.length)).toBe(1);
  const sequences = await page.evaluate(() => (window as any).routingNative.sequences); expect(sequences).toEqual(sequences.map((_: number, index: number) => index + 1));
});
test('reused INC listener keeps each handle alive until its own close', async ({page}) => {
  const guest = await open(page);
  await guest.locator('#use-ping').click();
  await guest.locator('#subscribe').click();
  await guest.locator('#second-subscribe').click();
  const operations = (type: string) => page.evaluate(type =>
    (window as any).routingNative.calls.filter((call: any) => call.type === type && call.topic === 'napplet:ping').length, type);
  await expect.poll(() => operations('inc.subscribe')).toBe(1);
  const deliver = (payload: number) => page.evaluate(payload =>
    (window as any).routingPush({type:'inc.event',topic:'napplet:ping',sender:'peer',payload}), payload);
  const received = () => guest.locator('#topic-events').evaluate(node =>
    JSON.parse(node.textContent || '[]').map((event: {payload:number}) => event.payload));
  await deliver(1);
  await expect.poll(received).toEqual([1, 1]);
  await guest.locator('#unsubscribe').click();
  await deliver(2);
  await expect.poll(received).toEqual([1, 1, 2]);
  expect(await operations('inc.unsubscribe')).toBe(0);
  await guest.locator('#second-unsubscribe').click();
  await expect.poll(() => operations('inc.unsubscribe')).toBe(1);
  await deliver(3);
  await expect.poll(() => page.evaluate(() => (window as any).routingNative.acks.length)).toBe(3);
  expect(await received()).toEqual([1, 1, 2]);
  await guest.locator('#emit').click();
  await expect.poll(() => operations('inc.emit')).toBe(1);
});
test('INC emissions stay fire-and-forget in the guest wire despite internal native correlation', async ({page}) => {
  const guest = await open(page); await guest.locator('#emit').click();
  await expect.poll(() => page.evaluate(() => (window as any).routingNative.calls.filter((value: any) => value.type === 'inc.emit').length)).toBe(1);
  const emit = await page.evaluate(() => (window as any).routingNative.calls.find((value: any) => value.type === 'inc.emit'));
  expect(Object.keys(emit).sort()).toEqual(['payload','topic','type']); expect(emit).not.toHaveProperty('id'); expect(emit).not.toHaveProperty('sender');
  await expect(guest.locator('#topic-events')).toBeEmpty();
});
test('INC rejects a 32,808-byte topic payload before it reaches the private port', async ({page}) => {
  await tracePort(page, ['inc.emit']);
  await open(page);
  const frame = page.frames().find(value => value.parentFrame() === page.mainFrame())!;
  const fits = '⚡'.repeat(10_922);
  const oversized = fits + 'é'.repeat(20);
  const raw = '{"label":"é + ⚡ 😀","nested":[null,false,0,{"__proto__":{"literal":true},"empty":""}]}';
  expect(Buffer.byteLength(JSON.stringify(fits))).toBe(32_768);
  expect(Buffer.byteLength(JSON.stringify(oversized))).toBe(32_808);
  const refusals = await frame.evaluate(({fits, oversized, raw}) => {
    const inc = (window as any).napplet.inc;
    const rejected: string[] = [];
    for (const value of [oversized, {nested:[new Uint8Array([1])]}, {nested:{['\ud83d']:'invalid'}}, ['\ude00']]) {
      try { inc.emit('opaque-topic', value); } catch (error) { rejected.push((error as Error).name); }
    }
    inc.emit('opaque-topic', JSON.parse(raw));
    inc.emit('opaque-topic', fits);
    return rejected;
  }, {fits, oversized, raw});
  const topic = 'opaque-topic';
  const events = [{type:'inc.emit', topic, payload:JSON.parse(raw)}, {type:'inc.emit', topic, payload:fits}];
  // Serialize in the browser before evaluation returns, including own __proto__ data.
  const atPort = () => page.evaluate(() => JSON.stringify((window as any).portTrace.requests));
  const atNative = () => page.evaluate(() => JSON.stringify(
    (window as any).routingNative.calls.filter((call: any) => call.type === 'inc.emit')));
  await expect.poll(async () => JSON.parse(await atPort())).toEqual(events);
  await expect.poll(async () => JSON.parse(await atNative())).toEqual(events);
  expect(refusals).toEqual(['RangeError', 'TypeError', 'TypeError', 'TypeError']);
});

test('INC size failures send only channel closure controls and retain the delivered reason', async ({page}) => {
  await tracePort(page, ['inc.channel.broadcast', 'inc.channel.emit', 'inc.channel.close', 'hypergolic.inc.limit']);
  await open(page);
  const frame = page.frames().find(value => value.parentFrame() === page.mainFrame())!;
  await frame.evaluate(async () => {
    const guest = window as any;
    const inc = guest.napplet.inc;
    guest.sizeChannel = await inc.channel.open('peer-for-size');
    const large = 'x'.repeat(32_767);
    guest.sizeChannel.emit(large);
    inc.channel.broadcast(large);
  });
  const controls = [
    {type:'hypergolic.inc.limit', channelId:'native-channel', limit:'size'},
    {type:'hypergolic.inc.limit', limit:'size'},
  ];
  await expect.poll(() => page.evaluate(() => (window as any).portTrace.requests)).toEqual(controls);
  await expect.poll(() => page.evaluate(() =>
    (window as any).routingNative.calls.filter((call: any) => call.type === 'inc.__limit')))
    .toEqual(controls.map(control => ({...control, type:'inc.__limit'})));
  await page.evaluate(() => (window as any).routingPush({type:'inc.channel.closed', channelId:'native-channel', reason:'payload too large'}));
  await expect.poll(() => frame.evaluate(() => {
    let closed;
    const handle = (window as any).sizeChannel.onClosed((event: unknown) => { closed = event; });
    handle.close();
    return closed;
  })).toEqual({channelId:'native-channel', reason:'payload too large'});
});

test('INC binding queue overflow reports the reason and retains its accepted messages', async ({page}) => {
  await tracePort(page, ['inc.channel.close', 'hypergolic.inc.limit']);
  await open(page);
  const frame = page.frames().find(value => value.parentFrame() === page.mainFrame())!;
  await frame.evaluate(async () => {
    const guest = window as any;
    guest.bufferedChannel = await guest.napplet.inc.channel.open('peer-with-buffer');
  });
  await page.evaluate(() => {
    for (let payload = 0; payload < 33; payload++) {
      (window as any).routingPush({type:'inc.channel.event', channelId:'native-channel', sender:'peer-with-buffer', payload});
    }
  });
  const closed = {channelId:'native-channel', reason:'buffer overflow'};
  const control = {type:'hypergolic.inc.limit', channelId:closed.channelId, limit:'buffer'};
  await expect.poll(() => page.evaluate(() => (window as any).portTrace.requests)).toEqual([control]);
  await expect.poll(() => page.evaluate(() =>
    (window as any).routingNative.calls.filter((call: any) => call.type === 'inc.__limit')))
      .toEqual([{...control, type:'inc.__limit'}]);
  const retained = await frame.evaluate(() => {
    const buffered: unknown[] = [];
    let terminal;
    const channel = (window as any).bufferedChannel;
    channel.on((event: {payload:unknown}) => buffered.push(event.payload)).close();
    channel.onClosed((event: unknown) => { terminal = event; }).close();
    return {buffered, terminal};
  });
  expect(retained).toEqual({buffered:Array.from({length:32}, (_, index) => index), terminal:closed});
});

test('INC private limit notifications require the live INC grant and exact fields', () => {
  const sent: unknown[] = [];
  const native = {async routing(value: unknown) { sent.push(value); return null; }};
  const limit = {type:'hypergolic.inc.limit', limit:'buffer', channelId:'channel'};
  let live = false;
  const receive = createIncLimitReceiver(native, true, () => live);
  expect(receive(limit)).toBe(true);
  live = true;
  expect(createIncLimitReceiver(native, false, () => true)(limit)).toBe(true);
  expect(receive({...limit, sender:'forged'})).toBe(true);
  expect(receive({...limit, channelId:undefined})).toBe(true);
  expect(receive({...limit, limit:'unauthorized'})).toBe(true);
  expect(receive({...limit, type:'inc.__limit'})).toBe(false);
  expect(receive({type:'inc.channel.close'})).toBe(false);
  expect(sent).toEqual([]);
  expect(receive(limit)).toBe(true);
  expect(sent).toEqual([{...limit, type:'inc.__limit'}]);
});

test('a guest cannot forge native pushes and wrong-generation pushes have no SDK recipient', async ({page}) => {
  const guest = await open(page); await guest.locator('#subscribe').click();
  const frame = page.frames().find(value => value.parentFrame() === page.mainFrame())!;
  await frame.evaluate(() => parent.postMessage({type: 'hypergolic.native-response', message: JSON.stringify({type: 'routing.event', sessionId: 'routing-browser', delivery: 1, response: JSON.stringify({type: 'inc.event', topic: 'napplet:note/open', sender: 'forged', payload: 'must not arrive'})})}, '*'));
  await page.evaluate(() => (window as any).routingPush({type: 'inc.event', topic: 'napplet:note/open', sender: 'wrong-generation', payload: 'must not arrive'}, 'other-native-generation'));
  await expect(guest.locator('#topic-events')).toBeEmpty(); expect(await page.evaluate(() => (window as any).routingNative.acks.length)).toBe(0);
  await page.evaluate(() => (window as any).routingPush({type: 'inc.event', topic: 'napplet:note/open', sender: 'real-peer', payload: 'valid'}));
  await expect(guest.locator('#topic-events')).toContainText('real-peer'); await expect(guest.locator('#topic-events')).not.toContainText('forged');
});
test('wrong native correlation rejects dispatch without a fabricated success', async ({page}) => {
  const guest = await open(page); await page.evaluate(() => {(window as any).routingNative.mode = 'wrong-id';}); await guest.locator('#invoke').click();
  await expect(guest.locator('#intent-status')).toHaveText('Request failed: routing unavailable'); await expect(guest.locator('#intent-result')).toBeEmpty();
});
test('invalid push fields and duplicated delivery counters never reach SDK topic handlers', async ({page}) => {
  const guest = await open(page); await guest.locator('#subscribe').click();
  await page.evaluate(() => (window as any).routingPush({type: 'inc.event', topic: 'napplet:note/open', sender: 'peer', recipient: 'forged', payload: 'must not arrive'}));
  await expect(guest.locator('#topic-events')).toBeEmpty();
  await page.evaluate(() => {(window as any).routingNative.delivery = 0; (window as any).routingPush({type: 'inc.event', topic: 'napplet:note/open', sender: 'peer', payload: 'first'});});
  await expect(guest.locator('#topic-events')).toContainText('first');
  await page.evaluate(() => {(window as any).routingNative.delivery = 0; (window as any).routingPush({type: 'inc.event', topic: 'napplet:note/open', sender: 'peer', payload: 'duplicate'});});
  await expect(guest.locator('#topic-events')).not.toContainText('duplicate');
});

test('genuine SDK channel handles preserve symmetric ids, payloads and retained terminal closure', async ({page}) => {
 const guest=await open(page);await guest.locator('#peer').fill('signed-routing-peer-lab');await guest.locator('#open-channel').click();await expect(guest.locator('#channel-info')).toHaveText('{"id":"native-channel","peer":"signed-routing-peer-lab"}');
 await guest.locator('#channel-emit').click();await expect.poll(()=>page.evaluate(()=>(window as any).routingNative.calls.some((value:any)=>value.type==='inc.channel.emit'))).toBe(true);const sent=await page.evaluate(()=>(window as any).routingNative.calls.find((value:any)=>value.type==='inc.channel.emit'));
 expect(Object.keys(sent).sort()).toEqual(['channelId','payload','type']);expect(sent.channelId).toBe('native-channel');
 await page.evaluate(()=>(window as any).routingPush({type:'inc.channel.event',channelId:'native-channel',sender:'real-peer',payload:{nested:[null,false,3],literal:'+'}}));
 await expect(guest.locator('#channel-events')).toContainText('real-peer');
 await page.evaluate(()=>(window as any).routingPush({type:'inc.channel.closed',channelId:'native-channel',reason:'closed'}));await expect(guest.locator('#channel-status')).toHaveText('Channel closed.');
 await guest.locator('#late-closed').click();await expect(guest.locator('#late-close-result')).toHaveText('{"channelId":"native-channel","reason":"closed"}');
});
test('inbound canonical channel handle exists before subsequent native channel events', async ({page}) => {
 const guest=await open(page);
 await page.evaluate(()=>{const push=(window as any).routingPush;push({type:'inc.channel.opened',channelId:'inbound-channel',peer:'attested-opener'});push({type:'inc.channel.event',channelId:'inbound-channel',sender:'attested-opener',payload:null});});
 await expect(guest.locator('#channel-info')).toHaveText('{"id":"inbound-channel","peer":"attested-opener"}');await expect(guest.locator('#channel-events')).toContainText('"payload":null');
});
