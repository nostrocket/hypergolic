import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { expect, test, holdShellReadiness, type Page, type Frame } from './published-wire';

const generation = '4ba3bdc3-8130-4a46-b5b9-3d4087a214a6';
const media = 'media-90c4a736-d407-472b-bf89-8b6de2abdd0d';
const defaultPublisher = {generation, media, publisher: '1'.repeat(64), appId: 'media-test', eventId: '2'.repeat(64)};
const localPublisher = {generation:'79e57bb8-4f36-46df-b2ac-b2e964a0e999', media:'media-72cf9777-61bc-47be-aafb-c46e791a4cee',
  publisher:'3'.repeat(64), appId:'local-tone', eventId:'4'.repeat(64)};
async function open(page: Page, grant = true, mixed = false, liveProfile = false, modern = false, guestProfile = false, localTone = false, resource = false) {
  const publishing = localTone ? localPublisher : defaultPublisher;
  const html = localTone ? readFileSync(new URL('./fixtures/local-media-player.html', import.meta.url), 'utf8') :
    '<!doctype html><html><head><title>Media proof</title></head><body><p>Media proof</p></body></html>';
  const digest = (value: string) => createHash('sha256').update(value).digest('hex');
  const hash = digest(html);
  await page.addInitScript(({generation, media, publisher, appId, eventId, html, hash, version, grant, mixed, liveProfile, modern, guestProfile, resource}) => {
    if (window !== window.top) return;
    const listeners = new Set<(event:{data:string})=>void>();
    const send = (value:object) => { for (const listener of listeners) listener({data:window.nativeMessage(value)}); };
    const push = (message:object, sessionId = generation) => send({type:'media.event',sessionId,message});
    const requests: object[] = [];
    let lastSequence = 0;
    const effects = {transfers:0};
    const domains = mixed ? ['intent','keys','media','outbox'] : grant ? ['media','storage'] : ['storage'];
    if (resource) domains.splice(1,0,'resource');
    const acceptedWire: string[] = [];
    Object.defineProperty(window, '__mediaProof', {value:{requests,push,acceptedWire,effects,nativePlay:()=>{if(liveProfile){effects.transfers++;push({type:'media.state',sessionId:media,status:'buffering'});}}}});
    Object.defineProperty(window, 'HypergolicHost', {value:{
      addEventListener: (_name:string, listener:(event:{data:string})=>void) => listeners.add(listener),
      removeEventListener: (_name:string, listener:(event:{data:string})=>void) => listeners.delete(listener),
      postMessage(raw:string) {
        const row = JSON.parse(raw);
        if (row.type === 'artifact.read') send({type:'artifact.chunk',sessionId:generation,sequence:0,
          text:html,byteLength:html.length,totalBytes:html.length,publisher,
          appId,eventId,htmlHash:hash,version,domains,...(modern && {manifestFormat:'nip-5d'}),done:true});
        if (row.type !== 'media' && row.type !== 'capability' && row.type !== 'keys.binding') return;
        if (row.sequence !== lastSequence + 1 || row.type === 'media' && raw.length > 32 * 1024) return;
        lastSequence = row.sequence;
        if (row.type === 'keys.binding') {
          if (domains.includes('keys') && row.message.claim === true) {
            const response = JSON.stringify({type:'keys.binding.result',id:row.message.lease,bound:true});
            send({type:'capability.result',sessionId:generation,sequence:row.sequence,response});
          }
          return;
        }
        if (row.type === 'capability') {
          const message = JSON.parse(row.message);
          acceptedWire.push(message.type);
          let response;
          if (message.type === 'storage.get') response = {type:'storage.get.result',id:message.id,value:'ordinary path remains live'};
          if (message.type === 'outbox.query') response = {type:'outbox.query.result',id:message.id,events:[]};
          if (message.type === 'routing.call') {
            const route = message.message;
            response = {type:'routing.call.result',id:message.id,response:route.type === 'intent.invoke'
              ? {type:'intent.invoke.result',id:route.id,result:{ok:true,handled:true,
                archetype:route.request.archetype,action:route.request.action}} : null};
          }
          if (response) send({type:'capability.result',sessionId:generation,sequence:row.sequence,response:JSON.stringify(response)});
          return;
        }
        requests.push(row.message);
        acceptedWire.push(row.message.type);
        if (row.message.type === 'media.session.create') {
          if (row.message.owner === 'napplet' && guestProfile) {
            push({type:'media.session.create.result',id:row.message.id,sessionId:media,owner:'napplet'});
            push({type:'media.controls',sessionId:media,controls:['play','pause','stop']});
            return;
          }
          if (row.message.owner !== 'shell') {
            push({type:'media.session.create.result',id:row.message.id,error:'Unsupported media owner.'});return;
          }
          if (row.message.live === true && !liveProfile) {
            push({type:'media.session.create.result',id:row.message.id,error:'Live radio needs renewed Media access.'});return;
          }
          push({type:'media.session.create.result',id:row.message.id,sessionId:media,owner:'shell'});
          push({type:'media.state',sessionId:media,status:'paused',volume:1});
          push({type:'media.capabilities',sessionId:media,actions:['stop','volume']});
          push({type:'media.controls',sessionId:media,controls:['play','pause','stop']});
        }
      },
    }});
  }, {...publishing,html,hash,version:digest(`${hash} /index.html\n`),grant,mixed,liveProfile,modern,guestProfile,resource});
  await page.goto(`/assets/runtime/index.html?sessionId=${publishing.generation}&source=published`);
  await expect(page.frameLocator('#napplet').getByText(localTone ? 'Start local tone' : 'Media proof')).toBeVisible();
  const guest = await (await page.locator('#napplet').elementHandle())?.contentFrame();
  if (!guest) throw new Error('Missing proof frame');
  if (!modern) await guest.evaluate(() => (window as any).napplet.shell.ready());
  return guest;
}

for (const grant of [false, true]) {
  test(`published media policy allows only ${grant ? 'local blobs' : 'no media'} with the selected grants`, async ({page}) => {
    const guest = await open(page, grant, false, false, true);
    const policy = await guest.locator('meta[http-equiv="Content-Security-Policy"]').first().getAttribute('content');
    const directives = policy?.split('; ');
    expect(directives?.filter(rule => rule.startsWith('media-src '))).toEqual([grant ? 'media-src blob:' : "media-src 'none'"]);
    expect(directives).toContain("connect-src 'none'");
  });
}

test('modern Media creates and retires a session on one port while Shell readiness is withheld', async ({page}) => {
  const readWire = await holdShellReadiness(page);
  const guest = await open(page, true, false, false, true);
  const result = await guest.evaluate(async () => {
    const api = (window as any).napplet.media;
    const session = await api.createSession({owner:'shell',source:{url:'https://video.example.org/clip.mp4'}});
    const state = await new Promise(resolve => api.onState(session.sessionId,resolve));
    api.onEnded(session.sessionId, (value: {reason: string}) => document.body.dataset.ended = value.reason);
    api.destroySession(session.sessionId);
    return {session,state};
  });
  expect(result).toEqual({session:{sessionId:media,owner:'shell'},state:{status:'paused',volume:1}});
  await expect.poll(() => page.evaluate(() => (window as any).__mediaProof.requests.at(-1).type)).toBe('media.session.destroy');
  await page.evaluate(id => (window as any).__mediaProof.push({type:'media.session.ended',sessionId:id,reason:'preempted'}),media);
  await expect(guest.locator('body')).toHaveAttribute('data-ended','preempted');
  expect(await readWire()).toEqual({
    transfers:1, windowTypes:['napplet.hello'], portTypes:['shell.ready','media.session.create','media.session.destroy'],
  });
});

test('finite Media projects the signed Videos call shape and preserves late state and retirement', async ({page}) => {
  const guest = await open(page);
  const result = await guest.evaluate(() => (window as any).napplet.media.createSession({
    owner:'shell',source:{url:'https://video.example.org/clip.mp4',mimeType:'video/mp4'},
    metadata:{mediaType:'video',artwork:{url:'https://other.example.org/art.png'}}, autoplay:true, live:false,
    queue:[{url:'https://other.example.org/another.mp4'}],queueIndex:0,aspectRatio:16/9,loop:true,
  }));
  expect(result).toEqual({sessionId:media,owner:'shell'});
  const projected = await page.evaluate(() => (window as any).__mediaProof.requests);
  expect(projected).toEqual([{type:'media.session.create',id:expect.any(String),owner:'shell',url:'https://video.example.org/clip.mp4',metadata:{mediaType:'video',artwork:{url:'https://other.example.org/art.png'}}}]);
  const snapshots = await guest.evaluate(async media => {
    const api = (window as any).napplet.media;
    const state = await new Promise(resolve => api.onState(media,resolve));
    const actions = await new Promise(resolve => api.onCapabilities(media,resolve));
    (window as any).mediaEvents = [];
    api.onState(media,(value:unknown) => (window as any).mediaEvents.push(value));
    return {state,actions,available:(window as any).napplet.shell.supports('media')};
  }, media);
  expect(snapshots).toEqual({state:{status:'paused',volume:1},actions:['stop','volume'],available:true});
  await page.evaluate(({media}) => {
    const {push} = (window as any).__mediaProof;
    push({type:'media.state',sessionId:media,status:'playing'},'other-generation');
    push({type:'media.session.ended',sessionId:media,reason:'preempted'});
    push({type:'media.state',sessionId:media,status:'playing'});
  }, {media});
  expect(await guest.evaluate(media => new Promise(resolve => (window as any).napplet.media.onEnded(media,resolve)), media))
    .toEqual({sessionId:media,reason:'preempted'});
  expect(await guest.evaluate(() => (window as any).mediaEvents)).toEqual([{status:'paused',volume:1}]);
});

test('Media grant and exact-frame checks reject raw synthetic requests and unsupported profiles', async ({page}) => {
  const guest = await open(page);
  await page.evaluate(() => {
    const source = (document.querySelector('#napplet') as HTMLIFrameElement).contentWindow;
    window.dispatchEvent(new MessageEvent('message',{source,data:{type:'media.session.create',id:'fake',owner:'shell',source:{url:'https://public.example.org/fake.mp4'}}}));
  });
  const errors = await guest.evaluate(async () => {
    const api = (window as any).napplet.media;
    return Promise.all([
      api.createSession({owner:'napplet'}),
      api.createSession({owner:'shell',live:true,source:{url:'https://public.example.org/live'}}),
      api.createSession({owner:'shell',source:{url:'https://public.example.org/hls',mimeType:'application/vnd.apple.mpegurl'}}),
    ]);
  });
  expect(errors).toEqual([{error:'Unsupported media owner.'},{error:'Live radio needs renewed Media access.'},{error:'Unsupported media request.'}]);
  expect(await page.evaluate(() => (window as any).__mediaProof.requests)).toEqual([{type:'media.session.create',id:expect.any(String),owner:'napplet'},
    {type:'media.session.create',id:expect.any(String),owner:'shell',url:'https://public.example.org/live',live:true}]);
  expect(await page.evaluate(() => (window as any).__mediaProof.effects.transfers)).toBe(0);
});

test('a verified frame without Media cannot use a raw request to reach native', async ({page}) => {
  const guest = await open(page, false);
  expect(await guest.evaluate(() => {
    const api = (window as any).napplet;
    window.parent.postMessage({type:'media.session.create',id:'ungranted',owner:'shell',source:{url:'https://public.example.org/clip.mp4'}},'*');
    window.parent.postMessage({type:'media.experimental.saveStatus',id:'ungranted',revision:'a'.repeat(32)},'*');
    return [typeof api.media,api.shell.supports('media')];
  })).toEqual(['undefined',false]);
  // Wait for an ordinary round trip after the denied messages.
  expect(await guest.evaluate(() => (window as any).napplet.storage.getItem('key'))).toBe('ordinary path remains live');
  expect(await page.evaluate(() => (window as any).__mediaProof.requests)).toEqual([]);
});


test('an escape-amplified Media URL cannot desynchronize ordinary native requests', async ({page}) => {
  const guest = await open(page);
  const results = await guest.evaluate(async () => {
    const api = (window as any).napplet;
    const invalid = await api.media.createSession({owner:'shell',source:{url:'\0'.repeat(8192)}});
    return {invalid,stored:await api.storage.getItem('key')};
  });
  expect(results).toEqual({invalid:{error:'Unsupported media request.'},stored:'ordinary path remains live'});
  expect(await page.evaluate(() => (window as any).__mediaProof.requests)).toEqual([]);
});

test('one verified mixed grant keeps Media, Outbox, Keys and Intent live without raw Relay', async ({page}) => {
  const guest = await open(page, true, true);
  const observed = await guest.evaluate(async () => {
    const api = (window as any).napplet;
    const invalid = await api.media.createSession({owner:'shell',source:{url:'\0'.repeat(8192)}});
    const video = await api.media.createSession({owner:'shell',source:{url:'https://video.example.org/clip.mp4'}});
    const outbox = await api.outbox.query({kinds:[1],limit:0});
    const intent = await api.intent.invoke('napplet:note/open');
    const key = await api.keys.registerAction({id:'clip.skip',label:'Skip',defaultKey:'s'});
    const surface = document.createElement('canvas');
    surface.dataset.testid = 'key-target';
    surface.tabIndex = 0;
    document.body.append(surface);
    (window as any).actions = 0;
    window.addEventListener('message', event => {
      if (event.isTrusted && event.source === parent && event.data?.type === 'hypergolic.private.media-active') {
        (window as any).keysActive = event.data.inputActive;
      }
    });
    api.keys.onAction('clip.skip', () => (window as any).actions++);
    return {invalid, video, outbox, intent, key, relay:typeof api.relay};
  });
  expect(observed).toMatchObject({invalid:{error:'Unsupported media request.'},video:{sessionId:media,owner:'shell'},
    outbox:{events:[]},intent:{ok:true},key:{binding:'S'},relay:'undefined'});
  const wire = await page.evaluate(() => (window as any).__mediaProof.acceptedWire as string[]);
  expect(wire.filter(type => type === 'media.session.create')).toHaveLength(1);
  expect(wire).toContain('outbox.query');
  expect(wire).toContain('routing.call');
  expect(wire.some(type => type.startsWith('relay.'))).toBe(false);
  await guest.getByTestId('key-target').focus();
  await page.evaluate(() => (window as any).__hypergolicMediaActive(true));
  await expect.poll(() => guest.evaluate(() => (window as any).keysActive)).toBe(true);
  await page.keyboard.press('s');
  expect(await guest.evaluate(() => (window as any).actions)).toBe(1);
  await page.evaluate(() => (window as any).__hypergolicMediaActive(false));
  await expect.poll(() => guest.evaluate(() => (window as any).keysActive)).toBe(false);
  await page.keyboard.press('s');
  expect(await guest.evaluate(() => (window as any).actions)).toBe(1);
});


test('live Media projects the signed Funclet shape and publisher play cannot substitute native source Play',async({page})=>{
  const guest=await open(page,true,false,true);
  const created=await guest.evaluate(()=> (window as any).napplet.media.createSession({owner:'shell',source:{url:'https://radio.example.org/stream'},metadata:{title:'Synthetic station',mediaType:'audio'},live:true,autoplay:false}));
  expect(created).toEqual({sessionId:media,owner:'shell'});
  expect(await page.evaluate(()=>(window as any).__mediaProof.requests)).toEqual([{type:'media.session.create',id:expect.any(String),owner:'shell',url:'https://radio.example.org/stream',live:true,metadata:{title:'Synthetic station',mediaType:'audio'}}]);
  await guest.evaluate(media=>(window as any).napplet.media.sendCommand(media,'play'),media);
  expect(await page.evaluate(()=>(window as any).__mediaProof.effects.transfers)).toBe(0);
  await page.evaluate(()=>(window as any).__mediaProof.nativePlay());
  expect(await page.evaluate(()=>(window as any).__mediaProof.effects.transfers)).toBe(1);
});


async function prepareReviewMedia(guest: Frame) {
  await guest.evaluate(async media => {
    const api = (window as any).napplet;
    await api.media.createSession({owner:'shell',source:{url:'https://radio.example.org/stream'},live:true});
    const canvas = document.createElement('canvas');canvas.tabIndex=0;canvas.dataset.testid='review-canvas';
    const field = document.createElement('input');field.dataset.testid='review-editor';
    const button = document.createElement('button');button.textContent='Guest action';
    document.body.append(canvas,field,button);
    (window as any).reviewProof={actions:0,clicks:0,metadataRequests:0,status:'paused',rawKeys:0,rawPointer:0};
    button.onclick=()=>{(window as any).reviewProof.clicks++;};
    window.addEventListener('keydown',()=>{(window as any).reviewProof.rawKeys++;});
    window.addEventListener('message',event=>{
      if(event.isTrusted&&event.source===parent&&event.data?.type==='hypergolic.private.media-active')
        (window as any).inputBlockedSeen=event.data.inputBlocked;
    });
    for(const name of ['pointermove','mousemove'])window.addEventListener(name,()=>{(window as any).reviewProof.rawPointer++;});
    await api.keys.registerAction({id:'review.skip',label:'Skip',defaultKey:'s'});
    api.keys.onAction('review.skip',()=>{(window as any).reviewProof.actions++;});
    api.media.onState(media,(row:{status:string})=>{
      const proof=(window as any).reviewProof;
      if(row.status==='playing'&&proof.status!=='playing')proof.metadataRequests++;
      proof.status=row.status;
    });
  },media);
}

test('trusted review input occlusion preserves live media but blocks pointer, editor and Keys input', async ({page}) => {
  const guest = await open(page, true, true, true);
  await prepareReviewMedia(guest);
  await page.evaluate(({media})=>{
    (window as any).__hypergolicMediaActive(true);
    (window as any).__mediaProof.nativePlay();
    (window as any).__mediaProof.push({type:'media.state',sessionId:media,status:'playing'});
  },{media});
  await guest.getByTestId('review-canvas').focus();await page.keyboard.press('s');
  await expect.poll(()=>guest.evaluate(()=>(window as any).reviewProof.actions)).toBe(1);
  await guest.getByTestId('review-canvas').hover();
  const keysBefore=await guest.evaluate(()=>(window as any).reviewProof.rawKeys);
  const pointerBefore=await guest.evaluate(()=>(window as any).reviewProof.rawPointer);
  expect(pointerBefore).toBeGreaterThan(0);
  const box=await guest.getByTestId('review-canvas').boundingBox();expect(box).not.toBeNull();
  await guest.evaluate(()=>{
    const proof=(window as any).reviewProof;
    proof.restore={prevent:Event.prototype.preventDefault,stop:Event.prototype.stopImmediatePropagation,blur:HTMLElement.prototype.blur,
      source:Object.getOwnPropertyDescriptor(MessageEvent.prototype,'source'),data:Object.getOwnPropertyDescriptor(MessageEvent.prototype,'data'),
      cancelable:Object.getOwnPropertyDescriptor(Event.prototype,'cancelable')};
    Object.defineProperty(Event.prototype,'cancelable',{configurable:true,get:()=>false});
    Event.prototype.preventDefault=()=>{};Event.prototype.stopImmediatePropagation=()=>{};HTMLElement.prototype.blur=()=>{};
  });
  await page.evaluate(()=>(window as any).__hypergolicInputActive(false));
  await expect(page.locator('#napplet')).toHaveJSProperty('inert',true);
  await guest.evaluate(async()=>{
    Object.defineProperty(MessageEvent.prototype,'source',{configurable:true,get:()=>parent});
    window.postMessage({type:'hypergolic.private.media-active',active:true,inputActive:true,inputBlocked:false},'*');
    window.dispatchEvent(new MessageEvent('message',{source:parent,data:{type:'hypergolic.private.media-active',active:true,inputActive:true,inputBlocked:false}}));
    await new Promise(resolve=>setTimeout(resolve,20));
  });
  await guest.getByTestId('review-editor').evaluate((input:HTMLInputElement)=>input.focus());
  await page.keyboard.type('s');await page.keyboard.insertText('日本');
  expect(await guest.getByTestId('review-editor').inputValue()).toBe('');
  await guest.evaluate(()=>{
    Object.defineProperty(MessageEvent.prototype,'source',(window as any).reviewProof.restore.source);
    Object.defineProperty(MessageEvent.prototype,'data',{configurable:true,get:()=>({type:'hypergolic.private.media-active',active:true,inputActive:true,inputBlocked:false})});
  });
  await page.evaluate(()=>(window as any).__hypergolicInputActive(false));
  await guest.getByTestId('review-editor').evaluate((input:HTMLInputElement)=>input.focus());
  await page.keyboard.type('b');
  expect(await guest.getByTestId('review-editor').inputValue()).toBe('');
  await guest.getByTestId('review-canvas').evaluate((canvas:HTMLCanvasElement)=>canvas.focus());
  await page.keyboard.press('s');
  await page.mouse.move(box!.x+5,box!.y+5);await page.mouse.move(box!.x+25,box!.y+10);
  await expect(guest.getByRole('button',{name:'Guest action'}).click({trial:true,timeout:400})).rejects.toThrow();
  expect(await guest.evaluate(()=>{const {restore,...proof}=(window as any).reviewProof;return proof;})).toEqual({actions:1,clicks:0,metadataRequests:1,status:'playing',rawKeys:keysBefore,rawPointer:pointerBefore});
  const requests=await page.evaluate(()=>(window as any).__mediaProof.requests);
  expect(requests.some((row:{type:string})=>row.type==='media.session.destroy'||row.type==='media.command')).toBe(false);
  await guest.evaluate(()=>{
    const restore=(window as any).reviewProof.restore;
    Event.prototype.preventDefault=restore.prevent;Event.prototype.stopImmediatePropagation=restore.stop;HTMLElement.prototype.blur=restore.blur;
    Object.defineProperty(Event.prototype,'cancelable',restore.cancelable);
    Object.defineProperty(MessageEvent.prototype,'source',restore.source);Object.defineProperty(MessageEvent.prototype,'data',restore.data);
  });
  // Cancel removes input occlusion only; no paused -> playing edge or second metadata request.
  await page.evaluate(()=>(window as any).__hypergolicInputActive(true));
  await expect(page.locator('#napplet')).toHaveJSProperty('inert',false);
  await guest.getByTestId('review-canvas').focus();await page.keyboard.press('s');
  await expect.poll(()=>guest.evaluate(()=>(window as any).reviewProof.actions)).toBe(2);
  expect(await guest.evaluate(()=>(window as any).reviewProof.metadataRequests)).toBe(1);
  await guest.getByRole('button',{name:'Guest action'}).click();
  expect(await guest.evaluate(()=>(window as any).reviewProof.clicks)).toBe(1);
  // An actual native source/background deactivation still wins over later input updates.
  await page.evaluate(()=>{(window as any).__hypergolicMediaActive(false);(window as any).__hypergolicInputActive(true);});
  await expect(page.locator('#napplet')).toHaveJSProperty('inert',true);
  await expect.poll(()=>guest.evaluate(()=>(window as any).inputBlockedSeen)).toBe(true);
  await page.keyboard.press('s');
  expect(await guest.evaluate(()=>(window as any).reviewProof.actions)).toBe(2);
});


test('Media keeps terminal delivery and uses canonical IDs with late controls and unknown causes', async ({page}) => {
  const guest = await open(page, true, false, false, true);
  const initial = await guest.evaluate(async () => {
    const api = (window as any).napplet.media;
    const session = await api.createSession({owner:'shell',sessionId:'episode',source:{url:'https://video.example.org/clip.mp4'}});
    const controls = await new Promise(resolve => api.onControls(session.sessionId, resolve));
    api.updateSession('episode', {title:'Wrong ID'});
    api.updateSession(session.sessionId, {title:'Updated', artist:'Guest'});
    api.updateSession(session.sessionId, {title:'Changed'});
    api.reportState(session.sessionId, {status:'playing'});
    api.command(session.sessionId, {action:'pause', reason:'new-guest-reason'});
    (window as any).mediaStates = [];
    api.onState(session.sessionId, (state:unknown) => (window as any).mediaStates.push(state));
    return {session, controls};
  });
  expect(initial).toEqual({session:{sessionId:media,owner:'shell'},controls:['play','pause','stop']});
  await expect.poll(() => page.evaluate(() => (window as any).__mediaProof.requests.slice(1))).toEqual([
    {type:'media.session.update',sessionId:media,metadata:{title:'Updated',artist:'Guest'}},
    {type:'media.session.update',sessionId:media,metadata:{title:'Changed'}},
    {type:'media.command',sessionId:media,action:'pause'},
  ]);
  await page.evaluate(media => {
    const {push} = (window as any).__mediaProof;
    push({type:'media.state',sessionId:media,status:'stopped',position:4200,reason:'future-reason'});
    push({type:'media.session.ended',sessionId:media,reason:'future-retirement'});
    push({type:'media.session.ended',sessionId:media,reason:'ended'});
    push({type:'media.state',sessionId:media,status:'playing'});
  }, media);
  const events = await guest.evaluate(async media => {
    const api = (window as any).napplet.media;
    const terminal = await new Promise(resolve => api.onEnded(media, resolve));
    api.command(media, {action:'play'});
    return {terminal, states:(window as any).mediaStates};
  }, media);
  expect(events).toEqual({terminal:{sessionId:media},states:[{status:'paused',volume:1},{status:'stopped',position:4200}]});
  expect(await page.evaluate(() => (window as any).__mediaProof.requests.length)).toBe(4);
});


test('a verified napplet reports its own playback, accepts shell pause and loses output on retirement', async ({page}) => {
  const guest = await open(page, true, false, false, true, true);
  const result = await guest.evaluate(async () => {
    const api = (window as any).napplet.media;
    const session = await api.createSession({owner:'napplet',sessionId:'local',source:{url:'https://example.com/advisory'},
      metadata:{title:'Tone'},capabilities:['play','pause']});
    const controls = await new Promise(resolve => api.onControls(session.sessionId, resolve));
    const button = document.createElement('button');
    button.textContent = 'Start local tone';
    document.body.append(button);
    const audio = new AudioContext();
    const tone = audio.createOscillator();
    const volume = audio.createGain();
    volume.gain.value = 0.002;
    tone.connect(volume).connect(audio.destination);
    (window as any).guestMediaHistory = {audio, commands: []};
    button.addEventListener('click', async () => {
      tone.start(); await audio.resume();
      api.reportState(session.sessionId, {status:'playing',position:0,reason:'user'});
      api.updateSession(session.sessionId, {title:'Playing local tone'});
      api.reportCapabilities(session.sessionId, ['pause','stop']);
      api.command(session.sessionId, {action:'stop'});
    });
    api.onCommand(session.sessionId, async (command:{action:string;reason?:string}) => {
      (window as any).guestMediaHistory.commands.push(command);
      if (command.action !== 'pause') return;
      await audio.suspend();
      api.reportState(session.sessionId, {status:'paused',reason:command.reason});
    });
    api.onEnded(session.sessionId, () => { tone.stop(); void audio.close(); });
    return {session, controls};
  });
  expect(result).toEqual({session:{sessionId:media,owner:'napplet'},controls:['play','pause','stop']});
  await page.evaluate(() => {
    (window as any).__hypergolicMediaActive(true);
    (window as any).__hypergolicInputActive(true);
    (window as any).__hypergolicGuestOutput(true,true);
  });
  await guest.getByRole('button', {name:'Start local tone'}).click();
  await expect.poll(() => guest.evaluate(() => (window as any).guestMediaHistory.audio.state)).toBe('running');
  await page.evaluate(media => {
    (window as any).__hypergolicGuestOutput(false,true);
    (window as any).__mediaProof.push({type:'media.command',sessionId:media,action:'pause',reason:'focus-lost'});
  }, media);
  await expect.poll(() => guest.evaluate(() => (window as any).guestMediaHistory.audio.state)).toBe('suspended');
  await expect.poll(() => page.evaluate(() => (window as any).__mediaProof.requests)).toEqual([
    {type:'media.session.create',id:expect.any(String),owner:'napplet',metadata:{title:'Tone'},capabilities:['play','pause']},
    {type:'media.state',sessionId:media,status:'playing',position:0,reason:'user'},
    {type:'media.session.update',sessionId:media,metadata:{title:'Playing local tone'}},
    {type:'media.capabilities',sessionId:media,actions:['pause','stop']},
    {type:'media.state',sessionId:media,status:'paused',reason:'focus-lost'},
  ]);
  await page.evaluate(media => {
    (window as any).__hypergolicMediaActive(true);
    const {push} = (window as any).__mediaProof;
    push({type:'media.session.ended', sessionId:media,reason:'preempted'});
    push({type:'media.command',sessionId:media,action:'play',reason:'focus-gained'});
  }, media);
  await expect.poll(() => guest.evaluate(() => (window as any).guestMediaHistory.audio.state)).toBe('closed');
  expect(await guest.evaluate(() => (window as any).guestMediaHistory.commands)).toEqual([{action:'pause',reason:'focus-lost'}]);
});


test('finite audio format and long-form seek cross the authenticated Media bridge', async ({page}) => {
  const guest = await open(page, true, false, false, true);
  const result = await guest.evaluate(async () => {
    const api = (window as any).napplet.media;
    const row = await api.createSession({owner:'shell', source:{url:'https://audio.example.org/episode',mimeType:'audio/x-m4a'},
      metadata:{title:'Long episode',mediaType:'audio'}});
    api.command(row.sessionId,{action:'seek',value:4200});
    return row;
  });
  expect(result).toEqual({sessionId:media,owner:'shell'});
  await expect.poll(() => page.evaluate(() => (window as any).__mediaProof.requests)).toEqual([
    {type:'media.session.create',id:expect.any(String),owner:'shell',url:'https://audio.example.org/episode',format:'m4a',metadata:{title:'Long episode',mediaType:'audio'}},
    {type:'media.command',sessionId:media,action:'seek',value:4200},
  ]);
});


test('independent shell and napplet publishers retain scoped lifecycle when output focus moves', async ({page, context}) => {
  const shellGuest = await open(page, true, false, false, true);
  const localPage = await context.newPage();
  const local = await open(localPage, true, false, false, true, true, true);
  const localId = localPublisher.media;
  await localPage.bringToFront();
  await localPage.evaluate(() => {
    (window as any).__hypergolicMediaActive(true);
    (window as any).__hypergolicInputActive(true);
    (window as any).__hypergolicGuestOutput(true, true);
  });
  await local.getByRole('button', {name:'Start local tone'}).click();
  await expect.poll(() => local.evaluate(() => (window as any).localTone.audio.state)).toBe('running');
  expect(await local.evaluate(() => (window as any).localTone.sessionId)).toBe(localId);
  await localPage.evaluate(({localId, generation}) => {
    const {push} = (window as any).__mediaProof;
    push({type:'media.session.ended',sessionId:localId,reason:'preempted'},generation);
    (window as any).__hypergolicGuestOutput(false,true);
    push({type:'media.command',sessionId:localId,action:'pause',reason:'focus-lost'});
  }, {localId,generation});
  await expect.poll(() => local.evaluate(() => (window as any).localTone.audio.state)).toBe('suspended');
  expect(await local.evaluate(() => (window as any).localTone.terminal)).toBeNull();
  await local.getByRole('button', {name:'Pause local tone'}).click();
  await localPage.evaluate(localId => {
    (window as any).__hypergolicGuestOutput(true,true);
    (window as any).__mediaProof.push({type:'media.command',sessionId:localId,action:'play',reason:'focus-gained'});
  }, localId);
  await expect.poll(() => local.evaluate(() => (window as any).localTone.commands.length)).toBe(2);
  expect(await local.evaluate(() => (window as any).localTone.audio.state)).toBe('suspended');
  await localPage.evaluate(localId => {
    (window as any).__hypergolicGuestOutput(false,true);
    (window as any).__mediaProof.push({type:'media.session.ended',sessionId:localId,reason:'preempted'});
    (window as any).__mediaProof.push({type:'media.command',sessionId:localId,action:'play',reason:'focus-gained'});
  }, localId);
  await expect.poll(() => local.evaluate(() => (window as any).localTone.audio.state)).toBe('closed');
  expect(await local.evaluate(() => (window as any).localTone.commands.length)).toBe(2);
  await page.bringToFront();
  const shellId = await shellGuest.evaluate(async () => {
    const api = (window as any).napplet.media;
    const result = await api.createSession({owner:'shell',sessionId:'player',source:{url:'https://audio.example.org/episode.mp3'}});
    (window as any).shellMediaStatuses = [];
    api.onState(result.sessionId,(value:unknown) => (window as any).shellMediaStatuses.push(value));
    return result.sessionId;
  });
  expect(shellId).toBe(media);
  await page.evaluate(({shellId,generation}) => {
    (window as any).__hypergolicMediaActive(false);
    const {push} = (window as any).__mediaProof;
    push({type:'media.state',sessionId:shellId,status:'paused',reason:'focus-lost'}, generation);
    push({type:'media.state',sessionId:shellId,status:'playing',position:4212});
    push({type:'media.state',sessionId:shellId,status:'stopped',reason:'ended',position:5000});
    push({type:'media.session.ended',sessionId:shellId,reason:'user'});
  }, {shellId,generation:localPublisher.generation});
  const result = await shellGuest.evaluate(async shellId => {
    const api = (window as any).napplet.media;
    const end = await new Promise(resolve => api.onEnded(shellId,resolve));
    return {end, states:(window as any).shellMediaStatuses};
  }, shellId);
  expect(result).toEqual({end:{sessionId:shellId,reason:'user'},states:[{status:'paused',volume:1},
    {status:'playing',position:4212},{status:'stopped',reason:'ended',position:5000}]});
});

test('extensionless finite audio reaches native detection without autoplay or an invented MIME type', async ({page}) => {
  const guest = await open(page, true, false, false, true);
  const url = 'https://audio.example.org/release/123?preview=true';
  const result = await guest.evaluate(url => (window as any).napplet.media.createSession({
    owner: 'shell', source: {url}, metadata: {mediaType: 'audio'}, autoplay: true,
  }), url);
  expect(result).toEqual({sessionId:media,owner:'shell'});
  expect(await page.evaluate(() => (window as any).__mediaProof.requests)).toEqual([
    {type:'media.session.create',id:expect.any(String),owner:'shell',url,format:'detect',metadata:{mediaType:'audio'}},
  ]);
});

const manifest = JSON.parse(readFileSync(new URL('../assets-manifest.json', import.meta.url), 'utf8'));
if (manifest.variant === 'production') {
  for (const modern of [true,false]) test('production refuses feed lookups without Resource access, modern=' + modern, async ({page}) => {
    expect(Object.keys(manifest.fixtures).sort()).toEqual(['nap-support','napplet-discovery']);
    const guest = await open(page, true, false, false, modern);
    const result = await guest.evaluate(async modern => {
      const api = (window as any).napplet.media;
      // Only the legacy transport accepts window messages after bootstrap.
      if (!modern) window.parent.postMessage({type:'media.experimental.feedBase', id:'raw', url:'https://audio.example.org/feed.xml'}, '*');
      const base = await api.experimentalListening.feedBase('https://audio.example.org/feed.xml');
      const session = await api.createSession({owner:'shell',source:{url:'https://audio.example.org/show.mp3'}});
      return [api.experimentalListening.planVersion, typeof api.experimentalListening.feedBase, base, session.owner];
    }, modern);
    expect(result).toEqual([1, 'function', null, 'shell']);
    expect(await page.evaluate(() => (window as any).__mediaProof.acceptedWire)).toEqual(['media.session.create']);
  });
}
for (const modern of [true,false]) test('feed directories exclude queries and response fields, modern=' + modern, async ({page}) => {
  const guest = await open(page, true, false, false, modern, false, false, true);
  await guest.evaluate(() => {
    const api = (window as any).napplet.media.experimentalListening;
    (window as any).directory = api.feedBase('https://podcast.example/feed.xml');
  });
  await expect.poll(() => page.evaluate(() => (window as any).__mediaProof.requests.length)).toBe(1);
  await page.evaluate(() => {
    const {requests,push} = (window as any).__mediaProof;
    const event = {id:requests[0].id, type:'media.experimental.feedDirectory', directory:'https://cdn.example/feed/'};
    push({...event, directory:'https://cdn.example/feed/?secret=x'});
    push({...event, token:'unexpected'});
    push({...event, directory:'https://cdn.example/private/episodes/'});
    push({...event, directory:'https://cdn.example/show/../episodes/'});
    push({...event, directory:'https://cdn.example/show/feed.xml'});
    push(event);
  });
  expect(await guest.evaluate(() => (window as any).directory)).toEqual('https://cdn.example/feed/');
});

for (const modern of [true,false]) test('recovery requires the requested plan and a bounded native position, modern=' + modern, async ({page}) => {
  const guest = await open(page, true, false, false, modern);
  await guest.evaluate(() => {
    const api = (window as any).napplet.media.experimentalListening;
    (window as any).recovery = api.recover('a'.repeat(32));
  });
  await expect.poll(() => page.evaluate(() => (window as any).__mediaProof.requests.length)).toBe(1);
  await page.evaluate(() => {
    const {requests,push} = (window as any).__mediaProof;
    const event = {...requests[0], type:'media.experimental.recovered', index:1, position:109.694};
    push({...event, revision:'b'.repeat(32)});
    push({...event, index:4});
    push({...event, position:-1});
    push({...event, url:'https://example.org/'});
    push(event);
  });
  expect(await guest.evaluate(() => (window as any).recovery)).toEqual({revision:'a'.repeat(32),index:1,position:109.694});
});

for (const modern of [true, false]) test('listening controls are scoped and opt-in, modern=' + modern, async ({page}) => {
  const guest = await open(page, true, false, false, modern);
  await guest.evaluate(async () => {
    const api = (window as any).napplet.media;
    const {sessionId} = await api.createSession({owner:'shell',source:{url:'https://audio.example.org/show.mp3'}});
    const test = api.experimentalListening;
    (window as any).changes = [];
    test.watch(sessionId, (snapshot:unknown) => (window as any).changes.push(snapshot));
    test.setRate(sessionId, 8);
    test.setSleep(sessionId, 'forever');
    test.setRate('unknown', 1);
    test.setRate(sessionId, 1.5);
    test.setSleep(sessionId, 'end');
  });
  const wire = () => page.evaluate(() => (window as any).__mediaProof.requests.slice(1));
  await expect.poll(wire).toEqual(['observe','rate-1.5','sleep-end'].map(action => ({
    type:'media.experimental.listening', sessionId:media, action,
  })));
  const snapshot = {ready:true, rate:1.5, sleep:'end', saved:true, fast:true, download:-1};
  await page.evaluate(({media,snapshot}) => {
    const {push} = (window as any).__mediaProof;
    const message = {type:'media.experimental.snapshot',sessionId:media,...snapshot};
    push({...message,rate:9});
    push({...message,download:150});
    push({...message,url:'https://hidden.example.org/'});
    push({type:'media.session.ended',sessionId:media,reason:'destroyed'});
    push({...message,rate:2});
  },{media,snapshot});
  await expect.poll(() => guest.evaluate(() => (window as any).changes)).toEqual([snapshot]);
});

test('only a bounded, explicit listening request reaches the shell', async ({page}) => {
  const guest = await open(page, true, false, false, true);
  const items = ['a','b'].map(key => ({url:'https://example.org/'+key+'.mp3',title:key,artist:'Show',position:12,rate:1.25}));
  const plan = {mode:'play',revision:'0123456789abcdef0123456789abcdef',items};
  const result = await guest.evaluate(async plan => {
    const media = (window as any).napplet.media;
    const first = plan.items[0]!;
    const second = plan.items[1]!;
    const submit = (experimentalPlan:object) => media.createSession({owner:'shell',source:{url:first.url},experimentalPlan});
    const invalid = [
      {...plan,mode:'autoplay'}, {...plan,items:[]}, {...plan,items:[second]}, {...plan,items:[first,first]},
      {...plan,items:[first,{...second,url:'http://example.org/b.mp3'}]},
      {...plan,mode:'remove'}, {...plan,revision:'old'}, {...plan,items:[{...first,rate:3}]},
      {...plan,items:Array.from({length:5},(_,i)=>({...first,url:i?first.url+i:first.url}))},
    ];
    for (const bad of invalid) if (!(await submit(bad)).error) return false;
    const {sessionId} = await submit(plan);
    media.experimentalListening.cancelNext(sessionId);
    return !!sessionId;
  },plan);
  expect(result).toBe(true);
  await expect.poll(() => page.evaluate(() => (window as any).__mediaProof.requests)).toEqual([
    {type:'media.session.create',id:expect.any(String),owner:'shell',url:items[0]!.url,format:'mp3',plan},
    {type:'media.experimental.listening',sessionId:media,action:'cancel-next'},
  ]);
});

for (const modern of [true,false]) test('independent save actions match only their own preview receipts, modern=' + modern, async ({page}) => {
  const guest = await open(page, true, false, false, modern);
  const revision = 'a'.repeat(32);
  await guest.evaluate(revision => {
    const api = (window as any).napplet.media.experimentalListening;
    (window as any).saveProbe = Promise.all([
      api.saveStatus(revision), api.cancelSave(revision), api.saveStatus(revision),
      api.saveStatus('bad').catch(() => 'invalid revision'),
    ]);
  }, revision);
  await expect.poll(() => page.evaluate(() => (window as any).__mediaProof.requests.length)).toBe(3);
  const requests = await page.evaluate(revision => {
    const {requests,push} = (window as any).__mediaProof;
    const event = {id:requests[0].id, type:'media.experimental.saveStatus.result', revision,
      state:'working', completed:1, index:1};
    push({...event, revision:'b'.repeat(32)});
    push({...event, source:'https://private.example.org'});
    push({...event, completed:5});
    push({type:'media.experimental.recovered',id:requests[0].id,revision,index:0,position:18});
    push({...event, savedMask:3});
    push({...event, id:requests[1].id, state:'cancelled', completed:0, index:0, savedMask:2});
    push({...event, id:requests[2].id, state:'interrupted', completed:0, index:0, savedMask:16});
    return requests;
  }, revision);
  expect(requests).toEqual([
    {type:'media.experimental.saveStatus', id:expect.any(String), revision},
    {type:'media.experimental.cancelSave', id:expect.any(String), revision},
    {type:'media.experimental.saveStatus', id:expect.any(String), revision},
  ]);
  expect(await guest.evaluate(() => (window as any).saveProbe)).toEqual([
    {revision,state:'working',completed:1,index:1}, {revision,state:'cancelled',completed:0,index:0,savedMask:2},
    {revision,state:'interrupted',completed:0,index:0}, 'invalid revision',
  ]);
});

test('independent downloads may be requested only for save and Wi-Fi plans', async ({page}) => {
  const guest = await open(page, true, false, false, true);
  const result = await guest.evaluate(async () => {
    const api = (window as any).napplet.media;
    const item = {url:'https://media.example.org/episode.mp3',title:'Episode',artist:'Show',position:0,rate:1};
    const submit = (mode:string, independent:unknown) => api.createSession({owner:'shell',source:{url:item.url},
      experimentalPlan:{revision:'2'.repeat(32), mode, items:[item], independent}});
    return {available: api.experimentalListening.independentSaveVersion, denied: await Promise.all([
      submit('play', true), submit('remove', true), submit('save', 'true'),
    ]), accepted:await submit('wifi', true)};
  });
  expect(result.available).toBe(1);
  expect(result.denied).toEqual(Array(3).fill({error:expect.any(String)}));
  expect(result.accepted).toEqual({owner:'shell',sessionId:media});
  expect(await page.evaluate(() => (window as any).__mediaProof.requests)).toEqual([
    expect.objectContaining({plan:expect.objectContaining({mode:'wifi',independent:true})}),
  ]);
});

test('an unsent independent cancel differs from a native unavailable reply', async ({page}) => {
  const guest = await open(page, true, false, false, true);
  const local = await guest.evaluate(async () => {
    const api = (window as any).napplet.media.experimentalListening;
    const revision = 'a'.repeat(32);
    (window as any).saveLookups = Promise.all(Array.from({length:4}, () => api.saveStatus(revision)));
    return api.cancelSave(revision).catch((error: Error) => error.message);
  });
  expect(local).toMatch(/Could not confirm cancellation/);
  await expect.poll(() => page.evaluate(() => (window as any).__mediaProof.requests.length)).toBe(4);
  await page.evaluate(() => {
    const {requests,push} = (window as any).__mediaProof;
    for (const {id} of requests) push({type:'media.experimental.unavailable',id});
  });
  expect(await guest.evaluate(() => (window as any).saveLookups)).toEqual([null, null, null, null]);
  await guest.evaluate(() => {
    const api = (window as any).napplet.media.experimentalListening;
    (window as any).saveCancel = api.cancelSave('a'.repeat(32));
  });
  await expect.poll(() => page.evaluate(() => (window as any).__mediaProof.requests.at(-1).type)).toBe('media.experimental.cancelSave');
  await page.evaluate(() => {
    const {requests,push} = (window as any).__mediaProof;
    push({type:'media.experimental.unavailable',id:requests.at(-1).id});
  });
  expect(await guest.evaluate(() => (window as any).saveCancel)).toBeNull();
});
