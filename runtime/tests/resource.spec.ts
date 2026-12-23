import {tracePort} from './port-trace';
import { test, expect } from '@playwright/test';
import {createHash, randomUUID} from 'node:crypto';
import {finalizeEvent} from 'nostr-tools/pure';
import {createResourceService} from '../../src/resources/resource-service';
import {createResourceBroker} from '../../src/resources/resource-broker';
import {createResourceTransfers} from '../../src/resources/resource-transfers';
import type {NativeRegistration} from '../../src/runtime/capability-protocol';
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=';
// Native-port double: genuine packaged SDK, Kehto, private adapter and DOM, without native DNS/TLS proof.
async function open(page: import('@playwright/test').Page, mode = 'image') {
  let payload = png;
  if (mode === 'audio') {
    const buffer = new ArrayBuffer(48044), view = new DataView(buffer), bytes = new Uint8Array(buffer);
    const tag = (offset:number,value:string) => {for(let i=0;i<value.length;i++) bytes[offset+i]=value.charCodeAt(i);};
    tag(0,'RIFF');view.setUint32(4,48036,true);tag(8,'WAVE');tag(12,'fmt ');view.setUint32(16,16,true);view.setUint16(20,1,true);view.setUint16(22,1,true);view.setUint32(24,8000,true);view.setUint32(28,16000,true);view.setUint16(32,2,true);view.setUint16(34,16,true);tag(36,'data');view.setUint32(40,48000,true);
    payload = Buffer.from(bytes).toString('base64');
  }
  await page.addInitScript(({png,mode})=>{
    if (window !== window.top) return;
    const listeners = new Set<(event:{data:string})=>void>();
    const calls: any[] = []; (window as any).resourceCalls = calls;
    const held: (() => void)[] = []; (window as any).releaseResourceResponses = () => { for (const release of held.splice(0)) release(); };
    const handle = '00000000-0000-4000-8000-000000000001';
    (window as any).HypergolicHost = {
      addEventListener: (_:string,listener:any)=>listeners.add(listener), removeEventListener:(_:string,listener:any)=>listeners.delete(listener),
      postMessage(raw:string) {
        const envelope=JSON.parse(raw);if(envelope.type !== 'capability') return;
        const request=JSON.parse(envelope.message);calls.push(request);
        const reply = (response: any) => {
          const data=JSON.stringify({type:'capability.result',sessionId:envelope.sessionId,sequence:envelope.sequence,
            response:response===null?null:JSON.stringify(response)});
          const deliver = () => { for(const listener of listeners)listener({data}); };
          if(mode === 'hold' && request.type === 'resource.bytes') held.push(deliver); else deliver();
        };
        const dispatch = (window as any).resolveResource;
        if (dispatch) { void dispatch(request).then(reply); return; }
        let response:any;
        if(request.type === 'resource.cancel')response=null;
        else if(mode === 'denied')response={type:request.type+'.error',id:request.id,error:'blocked-by-policy'};
        else if(request.type === 'resource.__chunk')response={type:request.type+'.result',id:request.id,base64:mode === 'tamper'?'QQ==':png};
        else if(request.type === 'resource.bytes')response={type:request.type+'.result',id:request.id,transfer:{handle,length:atob(png).length,mime:mode === 'audio'?'audio/wav':'image/png'}};
        else if (request.type === 'resource.bytesMany') {
          const urls = request.urls ?? request.requests.map((item: {url: string}) => item.url);
          response = {type: request.type+'.result', id: request.id, items: urls.map((url: string) => ({
            url, ok: true, transfer: {handle, length: atob(png).length, mime: 'image/png'},
          }))};
        }
        else if(request.type === 'resource.info')response={type:request.type+'.result',id:request.id,info:{schemes:[{scheme:'https',enabled:true},{scheme:'htree',enabled:false}],maxBytes:10485760,maxUrls:8}};
        reply(response);
      },
    };
  },{png:payload,mode});
  await page.goto('/assets/runtime/index.html?sessionId=resource-browser&fixture=resource-lab');
  const frame=page.frameLocator('#napplet');await expect(frame.getByTestId('lab')).toHaveAttribute('data-ready','true');return frame;
}
test('Resource Lab sends its immutable example through the ordinary Resource SDK and renders the returned preview', async ({page}) => {
  const frame = await open(page);
  await frame.getByRole('button', {name:'Try a verified Hashtree image'}).click();
  await expect(frame.locator('#status')).toHaveText('Hashtree file verified and loaded.');
  await expect(frame.locator('#preview img')).toBeVisible();
  expect(await page.evaluate(() => (window as any).resourceCalls[0]?.url)).toMatch(/^htree:\/\/nhash1/);
});

test('a mutable Hashtree resource reaches the SDK as a verified Blob using its signed root', async ({page}) => {
  const body = Uint8Array.from(Buffer.from(png,'base64'));
  const sha = (value: Uint8Array) => createHash('sha256').update(value).digest('hex');
  const root = sha(body), tree = 'Example/release';
  const event = JSON.parse(JSON.stringify(finalizeEvent({kind:30064, created_at:1_800_000_000, content:'',
    tags:[['d',tree],['l','hashtree'],['hash',root]]}, new Uint8Array(32).fill(17))));
  const storage: string[] = [];
  const service = createResourceService({
    servers:() => ['https://storage.public.org'],
    async sha256(bytes) {return sha(bytes);},
    async decryptHashtree() {throw new Error('The selected root has no key');},
    async https(url, _signal, active) {
      active();
      storage.push(url);
      return body;
    },
    query:{async query(filters, _signal, active) {
      active();
      expect(filters).toEqual([{kinds:[30064,30078],authors:[event.pubkey],'#d':[tree],limit:16}]);
      return [{event}];
    }},
  });
  const registration: NativeRegistration = {user:'1'.repeat(64), publisher:'2'.repeat(64), version:'3'.repeat(64),
    appId:'resource-lab', epoch:0, sessionId:'resource-browser', generation:'resource-browser', instanceId:'resource-browser',
    fixture:'resource-lab', domains:['resource'], resourceProfile:'hashtree-read-v1'};
  const broker = createResourceBroker({service, transfers:createResourceTransfers(randomUUID)}, {registration, assertActive() {}});
  try {
    await page.exposeFunction('resolveResource', async (request: unknown) => {
      const result = await broker.dispatch(request, {nativeToken:'controlled-lease', assertActive() {}});
      return result === null ? null : JSON.parse(result);
    });
    await open(page);
    const guest = page.frames().find(value => value.parentFrame() === page.mainFrame())!;
    const result = await guest.evaluate(async url => {
      const {resource} = (window as any).napplet;
      const items = await resource.bytesMany([url, 'data:text/plain,second', 'data:,%XX']);
      const info = await resource.info();
      return {
        image:items[0].blob instanceof Blob && items[0].blob.type,
        bytes:btoa(String.fromCharCode(...new Uint8Array(await items[0].blob.arrayBuffer()))),
        text:await items[1].blob.text(), bad:items[2],
        schemes:info.schemes.filter((entry: {scheme:string}) => ['htree','hashtree'].includes(entry.scheme)),
      };
    }, `htree://${event.pubkey}/${encodeURIComponent(tree)}`);
    expect(result).toEqual({image:'image/png', bytes:png, text:'second', bad:{url:'data:,%XX',ok:false,error:'decode-failed'},
      schemes:[{scheme:'htree',enabled:true},{scheme:'hashtree',enabled:true}]});
    expect(storage).toEqual([`https://storage.public.org/${root}`]);
  } finally {broker.revoke();}
});

test('genuine SDK receives Blob, renders PNG and sees only public canonical envelopes',async({page})=>{
  const frame=await open(page);await frame.locator('#load').click();await expect(frame.locator('#status')).toHaveText('Resource loaded.');
  await expect(frame.getByTestId('lab')).toHaveAttribute('data-rendered','1x1');
  await expect(frame.locator('#receipt')).toContainText('image/png');await expect(frame.locator('#preview img')).toHaveCount(1);
  const calls=await page.evaluate(()=>(window as any).resourceCalls);expect(calls.map((value:any)=>value.type)).toEqual(['resource.bytes','resource.__chunk']);
  const guest=page.frames().find(value=>value.parentFrame()===page.mainFrame())!;
  await guest.evaluate(()=>parent.postMessage({type:'resource.__chunk',id:'forged',handle:'00000000-0000-4000-8000-000000000001',offset:0},'*'));
  expect(await page.evaluate(()=>(window as any).resourceCalls.length)).toBe(2);
  await frame.locator('#clear').click();await expect(frame.locator('#preview img')).toHaveCount(0);
});
for(const mode of ['denied','tamper'])test(`resource ${mode} returns canonical SDK failure without a partial image`,async({page})=>{
  const frame=await open(page,mode);await frame.locator('#load').click();await expect(frame.locator('#status')).toContainText(mode==='denied'?'blocked-by-policy':'decode-failed');await expect(frame.locator('#preview img')).toHaveCount(0);
});
test('resource info reports selected scheme limits through actual SDK',async({page})=>{
  const frame=await open(page);await frame.locator('#info').click();await expect(frame.locator('#receipt')).toContainText('10485760');await expect(frame.locator('#receipt')).toContainText('htree');
});

test('SDK AbortSignal sends cancel without ACK and suppresses late bytes', async ({page}) => {
  const frame = await open(page, 'hold');
  await frame.locator('#load').click();
  await expect(frame.locator('#cancel')).toBeEnabled();
  await frame.locator('#cancel').click();
  await expect(frame.locator('#status')).toHaveText('Load cancelled.');
  await expect.poll(() => page.evaluate(() => (window as any).resourceCalls.map((call:any) => call.type))).toEqual(['resource.bytes', 'resource.cancel']);
  await page.evaluate(() => (window as any).releaseResourceResponses());
  await expect(frame.locator('#preview img')).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).resourceCalls.some((call:any) => call.type === 'resource.__chunk'))).toBe(false);
});
for (const mode of ['one', 'all']) test(`SDK ${mode} object URL revocation before readiness prevents late allocation`, async ({page}) => {
  await open(page, 'hold');
  const guest = page.frames().find(value => value.parentFrame() === page.mainFrame())!;
  await guest.evaluate((mode) => {
    const resource = (window as any).napplet.resource;
    const handle = resource.bytesAsObjectURL('data:,sample');
    (window as any).pendingURL = handle;
    if (mode === 'one') handle.revoke(); else resource.revokeAllObjectURLs();
  }, mode);
  // The request crosses frames asynchronously. Releasing before it arrives would leave its response held.
  await expect.poll(() => page.evaluate(() => (window as any).resourceCalls.some((call: any) => call.type === 'resource.bytes'))).toBe(true);
  await page.evaluate(() => (window as any).releaseResourceResponses());
  expect(await guest.evaluate(async () => {
    const handle = (window as any).pendingURL;
    await handle.ready;
    return {url: handle.url, readyIsPromise: handle.ready instanceof Promise, enumerable: Object.keys(handle).includes('ready')};
  })).toEqual({url: '', readyIsPromise: true, enumerable: false});
});

test('trusted media gate pauses, retains position, rejects hidden play and requires manual Play on return', async ({page}) => {
  const frame = await open(page,'audio');
  const policy = await frame.locator('meta[http-equiv="Content-Security-Policy"]').first().getAttribute('content');
  expect(policy?.split('; ')).toEqual(expect.arrayContaining(['media-src blob:', "connect-src 'none'"]));
  await frame.locator('#load').click();await expect(frame.locator('#status')).toHaveText('Resource loaded.');
  await frame.locator('#play-resource').click();
  await expect.poll(() => frame.locator('audio').evaluate((media:HTMLAudioElement)=>media.currentTime)).toBeGreaterThan(0.5);
  await page.evaluate(() => (window as any).__hypergolicMediaActive(false));
  await expect.poll(() => frame.locator('audio').evaluate((media:HTMLAudioElement)=>media.paused)).toBe(true);
  let previous = -1, stable = 0;
  await expect.poll(async () => {
    const position = await frame.locator('audio').evaluate((media:HTMLAudioElement)=>media.currentTime);
    stable = Math.abs(position - previous) < 0.005 ? stable + 1 : 0;previous = position;return stable;
  }).toBeGreaterThanOrEqual(3);
  const pausedAt = previous;expect(pausedAt).toBeGreaterThan(0.1);
  expect(await frame.locator('audio').evaluate(async (media:HTMLAudioElement)=>{try{await media.play();return 'played';}catch(error){return (error as DOMException).name;}})).toBe('NotAllowedError');
  // A guest-origin forged message cannot lift the private parent gate.
  await frame.locator('audio').evaluate(()=>window.postMessage({type:'hypergolic.private.media-active',active:true},'*'));
  expect(await frame.locator('audio').evaluate(async (media:HTMLAudioElement)=>{try{await media.play();return 'played';}catch(error){return (error as DOMException).name;}})).toBe('NotAllowedError');
  await page.evaluate(() => (window as any).__hypergolicMediaActive(true));
  await expect(frame.locator('audio')).toHaveJSProperty('paused',true);
  expect(await frame.locator('audio').evaluate(async (media:HTMLAudioElement)=>{try{await media.play();return 'played';}catch(error){return (error as DOMException).name;}})).toBe('NotAllowedError');
  expect(await frame.locator('audio').evaluate((media:HTMLAudioElement)=>media.currentTime)).toBeCloseTo(pausedAt,2);
  await frame.locator('#play-resource').click();
  await expect.poll(() => frame.locator('audio').evaluate((media:HTMLAudioElement)=>media.currentTime)).toBeGreaterThan(pausedAt + 0.1);
});


test('game audio suspends on blur and resumes on the next focused gesture',async({page})=>{
  const frame=await open(page),button=frame.locator('#load');
  await button.evaluate(element=>{
    element.addEventListener('click',()=>{
      const context=new AudioContext(),oscillator=context.createOscillator(),quiet=context.createGain();
      quiet.gain.value=0;oscillator.connect(quiet).connect(context.destination);oscillator.start();
      Reflect.set(window,'gameAudio',context);void context.resume();
    },{once:true});
  });
  await button.click();
  const state=()=>button.evaluate(()=>Reflect.get(window,'gameAudio').state);
  await expect.poll(state).toBe('running');
  await page.evaluate(()=>(window as any).__hypergolicMediaActive(false));
  await expect.poll(state).toBe('suspended');
  expect(await button.evaluate(async()=>{try{await Reflect.get(window,'gameAudio').resume();return 'played';}catch(error){return (error as DOMException).name;}})).toBe('NotAllowedError');
  await page.evaluate(()=>(window as any).__hypergolicMediaActive(true));
  await expect(button).toBeEnabled();
  await expect.poll(state).toBe('suspended');
  await button.click();await expect.poll(state).toBe('running');
  await button.evaluate(()=>Reflect.get(window,'gameAudio').close());
});

test('canonical single and bulk success envelopes carry MIME matching the reconstructed Blob', async ({page}) => {
  await tracePort(page,['resource.bytes.result','resource.bytesMany.result']);
  await open(page);
  const guest = page.frames().find(value => value.parentFrame() === page.mainFrame())!;
  const blobs = await guest.evaluate(async () => {
    const resource = (window as any).napplet.resource;
    const one = await resource.bytes('https://example.com/one.png');
    const items = await resource.bytesMany(['https://example.com/two.png','https://example.com/three.png']);
    return Promise.all([one, ...items.map((item: {blob:Blob}) => item.blob)].map(async (blob: Blob) => ({
      isBlob:blob instanceof Blob, mime:blob.type,
      base64:btoa(String.fromCharCode(...new Uint8Array(await blob.arrayBuffer()))),
    })));
  });
  expect(blobs).toEqual(Array.from({length:3}, () => ({isBlob:true,mime:'image/png',base64:png})));
  const received = await page.evaluate(() => (window as any).portTrace.replies.flatMap((value:any) =>
    (value.items ?? [value]).map((item:any) => ({type:value.type,mime:item.mime,blob:item.blob}))));
  expect(received).toEqual([
    {type:'resource.bytes.result',mime:'image/png',blob:png},
    {type:'resource.bytesMany.result',mime:'image/png',blob:png},
    {type:'resource.bytesMany.result',mime:'image/png',blob:png},
  ]);
});

test('the SDK rejects noncanonical byte strings and leaves valid bulk siblings intact', async ({page}) => {
  await page.addInitScript(() => {
    if (window !== top) return;
    window.addEventListener('message', event => {
      if (event.source !== document.querySelector('iframe')?.contentWindow || event.data?.type !== 'napplet.hello') return;
      const port = event.ports[0]!;
      const send = port.postMessage.bind(port);
      let next = 0;
      const invalid = ['YQ','YR==','YQ==\n',new Uint8Array([97])];
      port.postMessage = (message: any) => {
        if (message.type === 'resource.bytes.result') message = {...message, blob:invalid[next++]};
        if (message.type === 'resource.bytesMany.result') message = {...message, items:message.items.map(
          (item: any, index: number) => index === 1 ? {...item, blob:'YR=='} : item)};
        send(message);
      };
    });
  });
  await open(page);
  const guest = page.frames().find(value => value.parentFrame() === page.mainFrame())!;
  const outcome = await guest.evaluate(async () => {
    const resource = (window as any).napplet.resource;
    const errors = [];
    for (let index=0; index<4; index++) {
      try {await resource.bytes('https://example.com/single.png');}
      catch (error) {errors.push((error as Error).message);}
    }
    const sources = ['https://example.com/first.png','https://example.com/second.png','https://example.com/third.png'];
    const items = await resource.bytesMany(sources);
    return {errors,items:items.map((item: any) => ({url:item.url,result:item.ok && item.blob instanceof Blob ? item.blob.type : item.error}))};
  });
  expect(outcome).toEqual({errors:Array(4).fill('decode-failed'),items:[
    {url:'https://example.com/first.png',result:'image/png'},
    {url:'https://example.com/second.png',result:'decode-failed'},
    {url:'https://example.com/third.png',result:'image/png'},
  ]});
});

test('modern Resource arguments preserve single hints and ordered batch items through the host', async ({page}) => {
  await open(page);
  const guest = page.frames().find(frame => frame.parentFrame() === page.mainFrame())!;
  const input = {url: `blossom:${'a'.repeat(64)}?xs=cdn.example.com&xs=mirror.example.com`,
    servers: Array.from({length: 10}, (_, index) => `https://cdn${index}.example.com`)};
  const items = [input, {url: 'https://assets.example.com/second.png'}];
  const outputs = await guest.evaluate(async ({input, items}) => {
    const resource = (window as any).napplet.resource;
    const blob = await resource.bytes(input.url, {servers: input.servers});
    const pending = resource.bytesMany(items);
    items[0].url = 'https://assets.example.com/changed.png';
    items.reverse();
    const batch = await pending;
    return [blob.type, ...batch.map((item: {url: string; blob: Blob}) => [item.url, item.blob.type])];
  }, {input, items});
  expect(outputs).toEqual(['image/png', ...items.map(item => [item.url, 'image/png'])]);
  const calls = await page.evaluate(() => (window as any).resourceCalls);
  expect(calls.filter((call: {type: string}) => call.type !== 'resource.__chunk')).toEqual([
    {type: 'resource.bytes', id: expect.any(String), ...input},
    {type: 'resource.bytesMany', id: expect.any(String), requests: items},
  ]);
});

test('oversized advisory server arrays stop at the WebView gate', async ({page}) => {
  await open(page);
  const guest = page.frames().find(frame => frame.parentFrame() === page.mainFrame())!;
  await guest.evaluate(async () => {
    const resource = (window as any).napplet.resource;
    parent.postMessage({type: 'resource.bytes', id: 'too-many-hints', url: `blossom:${'a'.repeat(64)}`,
      servers: Array(17).fill('https://cdn.example.com')}, '*');
    await resource.bytes('data:,control');
  });
  const calls = await page.evaluate(() => (window as any).resourceCalls);
  expect(calls.filter((call: {type: string}) => call.type === 'resource.bytes')).toEqual([
    {type: 'resource.bytes', id: expect.any(String), url: 'data:,control'},
  ]);
});
