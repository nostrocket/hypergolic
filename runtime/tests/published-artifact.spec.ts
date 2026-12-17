import { test, expect, type Page } from './published-wire';
import {tracePort} from './port-trace';
import {SIGNED_ROUTING_ROOT} from '../../tests/native/routing/published-root';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import {naddrEncode} from 'nostr-tools/nip19';

const generation = '12345678-1234-1234-1234-123456789abc';
const html = readFileSync('fixtures/ux-lab.html');
const approvalHtml = readFileSync('fixtures/approval-lab.html');
const digest = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest('hex');
const htmlHash = digest(html);
const version = digest(`${htmlHash} /index.html\n`);
const identity = {
  publisher: '1'.repeat(64), appId: 'published-test', eventId: '2'.repeat(64), version, htmlHash,
};

type Mode = 'bookmark-lists' | 'neighbor-resource' | 'file-documents-legacy' | 'file-documents' | 'modern-intent' | 'modern-services' | 'early-theme' | 'modern' | 'invalid-format' | 'unicode-full-chunk' | 'normal' | 'keys-domain' | 'count-domain' | 'bad-hash' | 'wrong-byte-length' | 'replayed-sequence' | 'unknown-domain' | 'relay-domain' | 'implied-wrappers' | 'attributed-head' | 'commented-head' | 'unsafe-head-comment' | 'upload-domain' | 'all-domains' | 'outbox-domain' | 'outbox-only' | 'published-approval' | 'intent-only' | 'soy-policy' | 'soy-policy-change'
  | 'snapshot' | 'snapshot-mismatch' | 'snapshot-title-change' | 'snapshot-discovery'
  | 'root-handler' | 'root-mismatch' | 'root-publisher-mismatch' | 'root-missing-format';

function artifactFor(mode: Mode): Buffer {
  if (mode.startsWith('root-')) return Buffer.from(SIGNED_ROUTING_ROOT.html);
  if (mode === 'file-documents' && process.env.HYPERGOLIC_NOTEPAD_ARTIFACT) {
    const bytes = readFileSync(process.env.HYPERGOLIC_NOTEPAD_ARTIFACT);
    expect(digest(bytes)).toBe('a4dacb9ff7ae3e3543dad675437f0a1817b4d47abd9d97ddedfc869c1f31797e');
    return bytes;
  }
  if (mode.startsWith('file-documents')) return Buffer.from('<!doctype html><html><head><title>Documents</title></head><body>Documents</body></html>');
  if (mode === 'modern-services' || mode === 'bookmark-lists') return Buffer.from('<!doctype html><html><head><title>Services</title></head><body>Services</body></html>');
  if (mode === 'early-theme') return Buffer.from('<!doctype html><html><head><script>window.napplet.theme.get().then(theme => document.body.textContent = theme.colors.primary)</script></head><body>Waiting</body></html>');
  if (mode === 'published-approval') return approvalHtml;
  if (mode === 'intent-only' || mode === 'modern-intent') return Buffer.from('<!doctype html><html><head><title>Intent</title></head><body><output id="deliveries"></output></body></html>');
  const source = html.toString();
  if (mode === 'unicode-full-chunk') return Buffer.from(source.replace('</head>', '<!--' + '🙂/\n'.repeat(70 * 1024) + '--></head>'));
  if(mode==='soy-policy'||mode==='soy-policy-change'||mode==='snapshot-title-change')return Buffer.from(source.replace('</body>','<!--'+'x'.repeat(272*1024)+'--></body>'));
  if (mode === 'keys-domain') return Buffer.from(source.replace('</body>', `
    <keys-declarative-editor id="keys-declarative" style="display:block">
      <template shadowrootmode="closed"><input aria-label="Declarative editor"></template>
    </keys-declarative-editor></body>`));
  if (mode === 'implied-wrappers') return Buffer.from(`<!doctype html><!-- Field guide --><title>Field guide</title>
    <script>window.firstScript = {
      api: Boolean(window.napplet?.shell),
      theme: window.napplet.shell.supports('theme'),
      relay: window.napplet.shell.supports('relay'),
      unknown: window.napplet.shell.supports('toString'),
      services: window.napplet.shell.services,
      policy: document.head.firstElementChild?.getAttribute('http-equiv'),
      title: document.title
    };</script><p id="welcome">Ready</p>`);
  if (mode === 'attributed-head') return Buffer.from(source.replace('<head>', '<HEAD data-fixture="attribute">'));
  if (mode === 'commented-head') {
    const commented = source.replace('<!doctype html>', '<!doctype html>\n<!-- <head><meta http-equiv="Content-Security-Policy" content="default-src *"> -->');
    return Buffer.from(commented.replace('<head>\n', `<!-- Before the real head --><head>
      <script>
        window.prefixProbe = {sdk: Boolean(window.napplet?.shell), support: Boolean(window.hypergolicSupportReport)};
        fetch('/prefix-network-probe').then(() => prefixProbe.outcome = 'sent', () => prefixProbe.outcome = 'blocked');
      </script>`));
  }
  if (mode === 'unsafe-head-comment') return Buffer.from(source.replace('<!doctype html>',
    '<!doctype html><!--><script>fetch("/prefix-network-probe")</script>-->'));
  return html;
}

type KeyBindingCall = {sequence: number; sessionId: string; message: {lease: string; key: string; claim: boolean}};

async function openPublished(page: Page, mode: Mode = 'normal', extraQuery = '',
  ownerSession = generation, reserveKey?: (request: KeyBindingCall) => boolean) {
  if (reserveKey) await page.exposeFunction('reserveNativeKey', reserveKey);
  const artifact = artifactFor(mode);
  const artifactHash = digest(artifact);
  const artifactIdentity = {...identity,...(mode.startsWith('root-') ? {publisher:SIGNED_ROUTING_ROOT.event.pubkey,eventId:SIGNED_ROUTING_ROOT.event.id} : {}),
    htmlHash:artifactHash,version:digest(`${artifactHash} /index.html\n`)};
  await page.addInitScript(({ generation, htmlBase64, htmlLength, identity, badHashVersion, mode }) => {
    if (window !== window.top) return;
    let delivery = 0;
    const reserved = new Map<string, string>();
    function binding({sessionId, sequence, message}: KeyBindingCall) {
      const {key, lease, claim} = message;
      const local = () => {
        if (claim && !reserved.has(key)) {reserved.set(key, lease); return true;}
        if (!claim && reserved.get(key) === lease) reserved.delete(key);
        return false;
      };
      const reserveNativeKey = (window as any).reserveNativeKey;
      const result = reserveNativeKey ? reserveNativeKey({sessionId, sequence, message}) : local();
      void Promise.resolve(result).then(bound => {
        if (claim) state.reply(sequence, {type:'keys.binding.result', id:lease, bound});
      });
    }
    const held = new Set<number>();
    const state = { requests: [] as unknown[], diagnostics: [] as unknown[],
      accountSnapshot(pubkey: string) {
        for (const listener of listenerSet) listener({data:JSON.stringify({type:'identity.snapshot', sessionId:generation, pubkey})});
      },
      pushIntent(message: unknown, target = generation) {
        const sequence = ++delivery;
        for (const listener of listenerSet) listener({data: JSON.stringify({
          type: 'routing.event', sessionId: target, delivery: sequence, response: JSON.stringify(message),
        })});
      },
      offerIntent(message: unknown) {
        if (held.size === 4) return false;
        held.add(delivery + 1); state.pushIntent(message); return true;
      },
      reply(sequence: number, response: unknown) {
        for (const listener of listenerSet) listener({data: JSON.stringify({
          type: 'capability.result', sessionId: generation, sequence,
          response: response===null ? null : JSON.stringify(response),
        })});
      },
    };
    (window as any).__publishedTest = state;
    const bytes = Uint8Array.from(atob(htmlBase64), char => char.charCodeAt(0));
    const listenerSet = new Set<(event: { data: string }) => void>();
    const badHash = 'f'.repeat(64);
    const claims = mode === 'bad-hash'
      ? { ...identity, htmlHash: badHash, version: badHashVersion }
      : identity;
    // The bad-hash case keeps the NIP-5A version internally consistent with
    // its false file claim, so it reaches and exercises byte verification.
    const emit = (sequence: number) => {
      const part = window.publishedPart(bytes, sequence);
      const snapshot = mode.startsWith('snapshot') ? {
        appId: ' 5129:'+identity.eventId,
        snapshot:{kind:5129,eventId:mode==='snapshot-mismatch'?'f'.repeat(64):identity.eventId,
          title:mode==='snapshot-title-change'&&sequence>0?'Changed title':'Immutable snapshot'},
        ...(mode==='snapshot-discovery'?{publishedOpen:true}:{}),
      } : {};
      const root = mode.startsWith('root-') ? {
        appId:' 15129:'+identity.publisher,
        root:{kind:15129,publisher:mode==='root-publisher-mismatch'?'a'.repeat(64):identity.publisher,
          eventId:mode==='root-mismatch'?'a'.repeat(64):identity.eventId,title:'Routing Lab root handler'},
        ...(mode==='root-missing-format'?{}:{manifestFormat:'nip-5d'}),
      } : {};
      const envelope = {
        type: 'artifact.chunk', sessionId: generation,
        sequence: mode === 'replayed-sequence' ? sequence + 1 : sequence,
        ...part, byteLength: mode === 'wrong-byte-length' ? part.byteLength + 1 : part.byteLength,
        ...claims, ...snapshot, ...root, ...(mode === 'file-documents' || mode === 'modern-intent' || mode === 'modern-services' || mode === 'bookmark-lists' || mode === 'early-theme' || mode === 'count-domain' || mode === 'modern' || mode === 'implied-wrappers' || mode === 'snapshot' ? {manifestFormat:'nip-5d'} :
          mode === 'invalid-format' ? {manifestFormat:'unknown'} : {}), ...((mode==='soy-policy'||mode==='soy-policy-change')?{appData:{sourceKind:35129,policy:{profile:'soy.app-data/1',scope:mode==='soy-policy-change'&&sequence>0?'f'.repeat(64):'b7890c0793a7fa9c2570c56500f403724b1a4c0e453a9194ec7200132c634f8b',maxContentBytes:3072,relays:['wss://relay.damus.io'],defaultRelays:['wss://relay.damus.io']}}}:{}),
        domains: mode === 'bookmark-lists' ? ['identity','lists','relay'] : mode === 'neighbor-resource' ? ['neighbor','resource'] : mode.startsWith('file-documents') ? ['fs'] : mode === 'modern-services' ? ['identity','keys','outbox','resource','storage','theme'] : mode==='soy-policy'||mode==='soy-policy-change'?['identity','outbox','theme']:mode === 'intent-only' || mode === 'modern-intent' ? ['intent'] : mode === 'published-approval' ? ['identity', 'relay', 'theme'] : mode === 'unknown-domain' ? ['future-domain'] : mode === 'outbox-domain' ? ['outbox', 'relay', 'theme'] : mode === 'outbox-only' ? ['outbox', 'theme'] : mode === 'relay-domain' ? ['relay', 'theme'] : mode === 'upload-domain' ? ['upload'] : mode === 'keys-domain' ? ['keys', 'theme'] : mode === 'count-domain' ? ['count'] : mode === 'all-domains' ? ['config', 'identity', 'inc', 'intent', 'link', 'notify', 'outbox', 'relay', 'resource', 'storage', 'theme', 'upload'] : ['theme'],
      };
      if (mode.startsWith('root-')) envelope.domains = ['intent'];
      const wire = window.nativeMessage(envelope);
      for (const listener of listenerSet) listener({ data: wire });
    };
    Object.defineProperty(window, 'HypergolicHost', { value: {
      addEventListener: (_type: string, listener: (event: { data: string }) => void) => listenerSet.add(listener),
      removeEventListener: (_type: string, listener: (event: { data: string }) => void) => listenerSet.delete(listener),
      postMessage(raw: string) {
        const request = JSON.parse(raw);
        state.requests.push(request);
        if (request.type === 'routing-ack') held.delete(request.delivery);
        if (request.type === 'artifact.read') { emit(request.sequence); return; }
        if (request.type === 'keys.binding') { binding(request); return; }
        if (request.type === 'ready' || request.type === 'error') state.diagnostics.push(request);
        if (request.type === 'capability') {
          const wire = JSON.parse(request.message);
          let response;
          if ((mode === 'intent-only' || mode === 'modern-intent') && wire.type === 'routing.call') {
            const {message} = wire;
            const {archetype, action, convention} = message.request ?? {};
            const result = message.type === 'intent.invoke' ? {type: 'intent.invoke.result', id: message.id,
              result: {ok: true, handled: true, archetype, action, convention, handler: 'native-handler'}} : null;
            response = {type: 'routing.call.result', id: wire.id, response: result};
          }
          else if (mode.startsWith('file-documents') && wire.type.startsWith('fs.')) {
            void (window as any).fileOperation(wire).then((fields: object) =>
              state.reply(request.sequence,{type:wire.type + '.result',id:wire.id,...fields}));
            return;
          }
          else if (wire.type === 'count.query') {
            const receipt = {type:'count.query.result', id:wire.id};
            if (wire.filters[0]['#t']?.includes('no-accuracy')) {state.reply(request.sequence, null); return;}
            if (wire.filters[0]['#t']?.includes('closed')) response = {...receipt, ok:false, error:'relay-refused', count:99};
            else response = {...receipt, ok:true, count:wire.options?.approximate ? 23 : 0,
              ...(wire.options?.approximate ? {approximate:true} : {}), hll:'ab'.repeat(256),
              relays:['wss://private-settings.example'], events:['never returned']};
          }
          else if (wire.type === 'storage.get') response = {type:'storage.get.result', id:wire.id, value:'saved setting'};
          else if (wire.type === 'resource.info') response = {type:'resource.info.result', id:wire.id, info:{schemes:['data']}};
          else if (mode === 'bookmark-lists' && wire.type === 'lists.bookmarksAvailable') {
            response = {type:wire.type + '.result', id:wire.id, supported:true};
          }
          else if (mode === 'bookmark-lists' && wire.type === 'identity.getList') {
            response = {type:wire.type + '.result', id:wire.id, ...(wire.listType === 'bookmarks'
              ? {entries:['a'.repeat(64)]} : {entries:[], error:'identity list type unsupported'})};
          }
          else if (wire.type === 'identity.getPublicKey') response = {type: 'identity.getPublicKey.result', id: wire.id, pubkey: '1'.repeat(64)};
          else if (wire.type === 'outbox.query') response = {type: 'outbox.query.result', id: wire.id, events: []};
          else if (wire.type === 'outbox.publish' && wire.event?.content !== 'Reviewed ordinary publication') response = {type: 'outbox.publish.result', id: wire.id, ok: false, error: 'user rejected'};
          if (response) for (const listener of listenerSet) listener({data: JSON.stringify({type: 'capability.result', sessionId: generation, sequence: request.sequence, response: JSON.stringify(response)})});
        }
      },
    } });
    Object.defineProperty(window, 'localStorage', { get() { throw new DOMException('Storage disabled', 'SecurityError'); } });
    Object.defineProperty(window, 'sessionStorage', { get() { throw new DOMException('Storage disabled', 'SecurityError'); } });
  }, { generation: ownerSession, htmlBase64: artifact.toString('base64'), htmlLength: artifact.length, identity:artifactIdentity,
    badHashVersion: awaitHashVersionPlaceholder, mode });
  await page.goto(`/assets/runtime/index.html?sessionId=${ownerSession}&source=published${extraQuery}`);
}

// Navigation can finish before verified artifact bytes mount the guest.
async function publishedGuest(page: Page) {
  await expect(page.frameLocator('#napplet').getByTestId('lab')).toHaveAttribute('data-ready', 'true');
  const frameElement = await page.locator('#napplet').elementHandle();
  const guest = await frameElement?.contentFrame();
  if (!guest) throw new Error('Missing published napplet frame');
  await guest.evaluate(async () => { await (window as any).napplet.shell.ready(); });
  return guest;
}

// Calculated in Node to keep browser fixture setup simple and deterministic.
const awaitHashVersionPlaceholder = digest(`${'f'.repeat(64)} /index.html\n`);

for (const mode of ['modern','snapshot','normal'] as const) {
  test(`Kehto registers the verified document identity for ${mode}`, async ({page}) => {
    // Observe Kehto's trusted registry write without adding a diagnostic to the shipped host.
    await page.addInitScript(() => {
      if (window !== window.top) return;
      const set = Map.prototype.set;
      Map.prototype.set = function(key, value) {
        if (value?.provenance === 'nip-5d' && value.type === 'nip5d') {
          (window as any).registeredDocument = {id:value.dTag, hash:value.aggregateHash};
        }
        return set.call(this, key, value);
      };
    });
    await openPublished(page, mode);
    await publishedGuest(page);
    expect(await page.evaluate(() => (window as any).registeredDocument)).toEqual({
      id:mode === 'snapshot' ? ' 5129:'+identity.eventId : identity.appId,
      hash:mode === 'normal' ? version : htmlHash,
    });
  });
}

test('a modern Theme guest receives its first reply over the private port without shell.ready', async ({page}) => {
  await page.addInitScript(() => {
    if (window !== window.top) return;
    const wire = {windowTypes:[] as string[], portTypes:[] as string[], transferred:0};
    (window as any).themeTransport = wire;
    window.addEventListener('message', event => {
      if (event.source !== document.querySelector('iframe')?.contentWindow) return;
      wire.windowTypes.push(event.data.type);
      if (event.data.type !== 'napplet.hello') return;
      wire.transferred += event.ports.length;
      event.ports[0]?.addEventListener('message', request => {
        wire.portTypes.push(request.data.type);
        if (request.data.type === 'shell.ready') request.stopImmediatePropagation();
      });
    });
  });
  await openPublished(page, 'early-theme');
  await expect(page.frameLocator('#napplet').locator('body')).toHaveText(/#(?:F5A04B|AA4708)/i);
  expect(await page.evaluate(() => (window as any).themeTransport)).toEqual({
    windowTypes:['napplet.hello'], transferred:1, portTypes:['shell.ready', 'theme.get'],
  });
});

test('an authenticated modern guest gets one scoped Shell snapshot after other domains already work', async ({page}) => {
  await tracePort(page, ['shell.ready','shell.init']);
  await page.addInitScript(() => {
    if (window !== top) {
      window.MessageChannel = class extends MessageChannel {
        constructor() {
          super();
          (window as any).sendShellReady = () => this.port1.postMessage({type:'shell.ready'});
        }
      };
      return;
    }
    (window as any).holdReady = true;
    window.addEventListener('message', event => {
      if (event.source !== document.querySelector('iframe')?.contentWindow || event.data?.type !== 'napplet.hello') return;
      event.ports[0]?.addEventListener('message', request => {
        if ((window as any).holdReady && request.data?.type === 'shell.ready') request.stopImmediatePropagation();
      });
    });
  });
  await openPublished(page, 'modern-services');
  const body = page.frameLocator('#napplet').locator('body');
  await expect(body).toBeVisible();
  const early = await body.evaluate(async () => {
    const {shell, storage, theme} = (window as any).napplet;
    (window as any).earlyCalls = 0;
    shell.onReady(() => { (window as any).earlyCalls++; });
    shell.onReady(() => { (window as any).earlyCalls += 100; }).close();
    return {
      supportsShell:shell.supports('shell'), supportsStorage:shell.supports('storage'), supportsRelay:shell.supports('relay'),
      services:shell.services, primary:(await theme.get()).colors.primary, stored:await storage.getItem('example'),
    };
  });
  expect(early).toMatchObject({supportsShell:true, supportsStorage:true, supportsRelay:false, services:[], stored:'saved setting'});
  expect(early.primary).toBeTruthy();
  const trace = () => page.evaluate(() => (window as any).portTrace);
  expect((await trace()).replies).toEqual([]);
  expect((await trace()).requests).toEqual([{type:'shell.ready'}]);
  await page.evaluate(() => { (window as any).holdReady = false; });
  const ready = await body.evaluate(async () => {
    const {shell, theme} = (window as any).napplet;
    (window as any).sendShellReady();
    (window as any).sendShellReady();
    await theme.get(); // Deliver both ready messages before checking the trace.
    const snapshot = await shell.ready();
    let cached: unknown;
    shell.onReady((value: unknown) => {cached = value;});
    return {snapshot, cached:cached === snapshot, same:await shell.ready() === snapshot, callbacks:(window as any).earlyCalls};
  });
  expect(ready).toMatchObject({cached:true, same:true, callbacks:1});
  expect(ready.snapshot.capabilities.domains.slice().sort()).toEqual(['identity','keys','outbox','resource','shell','storage','theme']);
  expect(ready.snapshot.services.slice().sort()).toEqual(['hypergolic.close-check.v2','identity','theme']);
  expect((await trace()).requests).toHaveLength(3);
  expect((await trace()).replies).toEqual([{type:'shell.init', ...ready.snapshot}]);
});

test('legacy path-format uses granted Theme before receiving its one retained Shell init', async ({page}) => {
  await page.addInitScript(() => {
    if (window !== top) return;
    (window as any).holdReady = true;
    window.addEventListener('message', event => {
      if ((window as any).holdReady && event.source === document.querySelector('iframe')?.contentWindow &&
          event.data?.type === 'shell.ready') event.stopImmediatePropagation();
    });
  });
  await openPublished(page, 'normal');
  const body = page.frameLocator('#napplet').locator('body');
  await expect(body).toBeVisible();
  const early = await body.evaluate(async () => {
    const {shell, theme} = (window as any).napplet;
    (window as any).inits = [];
    window.addEventListener('message', event => {
      if (event.isTrusted && event.source === parent && event.data?.type === 'shell.init') (window as any).inits.push(event.data);
    });
    return {theme:shell.supports('theme'), relay:shell.supports('relay'), services:shell.services,
      colors:(await theme.get()).colors, inits:(window as any).inits};
  });
  expect(early).toMatchObject({theme:true, relay:false, services:[], inits:[]});
  expect(early.colors.primary).toBeTruthy();
  await page.evaluate(() => { (window as any).holdReady = false; });
  const ready = await body.evaluate(async () => {
    const {shell, theme} = (window as any).napplet;
    parent.postMessage({type:'shell.ready'}, '*');
    parent.postMessage({type:'shell.ready'}, '*');
    const snapshot = await shell.ready();
    await theme.get();
    return {snapshot, inits:(window as any).inits};
  });
  const snapshot = {capabilities:{domains:['shell','theme']}, services:['theme','hypergolic.close-check.v1']};
  expect(ready).toEqual({snapshot, inits:[{type:'shell.init', ...snapshot}]});
});

test('a Count-only guest gets scoped, correlated exact, approximate and unavailable results', async ({page}) => {
  await openPublished(page, 'count-domain');
  const guest = page.frameLocator('#napplet').locator('body');
  await expect(guest).toBeVisible();
  const filters = [{kinds:[1111], '#A':['30023:' + 'a'.repeat(64) + ':example']},
    {kinds:[1111], '#E':['b'.repeat(64)]}];
  const observed = await guest.evaluate(async (_, filters) => {
    const api = (window as any).napplet;
    const count = (tag: string, options?: {approximate: boolean}) =>
      api.count.query([{kinds:[1], '#t':[tag]}], options);
    return {
      available: Boolean(api.count), relay: Boolean(api.relay), zero: await api.count.query(filters),
      approximate: await api.count.query(filters, {approximate:true, hll:true}),
      unavailable: await count('no-accuracy'), estimateUnavailable: await count('no-accuracy', {approximate:true}),
      refused: await count('closed'),
      private: await api.count.query([{kinds:[4], authors:['a'.repeat(64)]}]),
      bounded: await api.count.query([{kinds:[1], '#t':['test'], limit:1}]),
    };
  }, filters);
  expect(observed).toEqual({
    available:true, relay:false, zero:{ok:true, count:0},
    approximate:{ok:true, count:23, approximate:true, hll:'ab'.repeat(256)},
    unavailable:{ok:false, error:'exact-count-unavailable'}, estimateUnavailable:{ok:false, error:'count-unavailable'},
    refused:{ok:false, error:'relay-refused'}, private:{ok:false, error:'policy-denied'}, bounded:{ok:false, error:'unsupported-filter'},
  });
  const calls = await page.evaluate(() => (window as any).__publishedTest.requests
    .filter((row: any) => row.type === 'capability').map((row: any) => JSON.parse(row.message)));
  expect(calls.map((row: any) => row.filters)).toEqual([filters, filters,
    [{kinds:[1], '#t':['no-accuracy']}], [{kinds:[1], '#t':['no-accuracy']}], [{kinds:[1], '#t':['closed']}]]);
  expect(new Set(calls.map((row: any) => row.id)).size).toBe(5);
});

test('published bookmarks expose public reads and standard private writes', async ({page}) => {
  await tracePort(page, ['identity.getList', 'identity.getList.result']);
  await page.addInitScript(() => {
    if (window === top) return;
    window.MessageChannel = class extends MessageChannel {
      constructor() {
        super();
        (window as any).sendListRequest = (message: object) => this.port1.postMessage(message);
      }
    };
  });
  await openPublished(page, 'bookmark-lists');
  const guest = page.frameLocator('#napplet').locator('body');
  await expect(guest).toBeVisible();
  const result = await guest.evaluate(async () => {
    const {shell, identity, lists} = (window as any).napplet;
    await shell.ready();
    const supported = await lists.supported();
    const publicEntries = await identity.getList('bookmarks');
    const formerCategoryError = await identity.getList('bookmarks.private.v1').then(
      () => null, (error: Error) => error.message);
    (window as any).sendListRequest({type:'identity.getList', id:'obsolete-visibility', listType:'bookmarks', visibility:'private'});
    return {members:supported.filter((list: {kind:number}) => [10000,30000,39089].includes(list.kind)), bookmarks:supported.find((list: {kind: number}) => list.kind === 10003), publicEntries, formerCategoryError};
  });
  expect(result).toEqual({
    members:[
      {kind:10000, type:'mute-list', addressable:false, supportedItemTypes:['pubkey'], privateItems:false},
      {kind:30000, type:'follow-sets', addressable:true, supportedItemTypes:['pubkey'], privateItems:false},
      {kind:39089, type:'starter-packs', addressable:true, supportedItemTypes:['pubkey'], privateItems:false},
    ],
    bookmarks:{kind:10003, type:'bookmarks', addressable:false, supportedItemTypes:['event'], privateItems:true},
    publicEntries:['a'.repeat(64)], formerCategoryError:'identity list type unsupported',
  });
  await expect.poll(() => page.evaluate(() => (window as any).portTrace.replies.find((reply: any) => reply.id === 'obsolete-visibility')))
    .toEqual({type:'identity.getList.result', id:'obsolete-visibility', entries:[], error:'invalid-request'});
  const reads = await page.evaluate(() => (window as any).__publishedTest.requests
    .filter((row: any) => row.type === 'capability').map((row: any) => JSON.parse(row.message))
    .filter((row: any) => row.type === 'identity.getList').map(({listType, visibility}: any) => ({listType, visibility})));
  expect(reads).toEqual([{listType:'bookmarks'}, {listType:'bookmarks.private.v1'}]);
});

test('a modern guest can answer a close check and retires on later window traffic', async ({page}) => {
  await openPublished(page, 'early-theme');
  const body = page.frameLocator('#napplet').locator('body');
  await expect(body).toHaveText(/#(?:F5A04B|AA4708)/i);
  await body.evaluate(() => {
    window.addEventListener('hypergolic.closeCheck', event => {
      (event as CustomEvent).detail.respond('dirty');
      (event as CustomEvent).detail.respond('clean');
    });
  });
  await page.evaluate(() => window.postMessage({type:'hypergolic.close-check.request', id:'draft-check'}, '*'));
  await expect.poll(() => page.evaluate(() => (window as any).__publishedTest.requests
    .find((request: any) => request.type === 'close-check.result')?.state)).toBe('dirty');
  await body.evaluate(() => parent.postMessage({type:'fixture.finished'}, '*'));
  await expect(page.locator('#napplet')).toHaveCount(0);
  await expect(page.getByRole('alert')).toBeVisible();
});

test('a busy private guest can answer a close check without admitting malformed or stale clean replies', async ({page}) => {
  await tracePort(page, ['theme.get.result']);
  await page.addInitScript(() => {
    if (window === top) return;
    window.MessageChannel = class extends MessageChannel {
      constructor() {
        super();
        const send = this.port1.postMessage.bind(this.port1);
        let request = 0;
        let late: () => void;
        window.addEventListener('hypergolic.closeCheck', event => {
          const {respond} = (event as CustomEvent).detail;
          switch (++request) {
            case 1:
              for (let i = 0; i < 65; i++) send({type:'theme.get', id:'burst-' + i});
              respond('clean');
              break;
            case 2:
              send({type:'hypergolic.closeCheck.result', id:'malformed', state:'clean', extra:true});
              break;
            case 3:
              late = () => respond('clean');
              break;
            case 4:
              late();
              respond('dirty');
              break;
          }
        });
      }
    };
  });
  await openPublished(page, 'early-theme');
  await expect(page.frameLocator('#napplet').locator('body')).toHaveText(/#(?:F5A04B|AA4708)/i);
  for (const [id, state] of [['busy','clean'], ['malformed','unknown'], ['expired','unknown'], ['next','dirty']]) {
    await page.evaluate(id => window.postMessage({type:'hypergolic.close-check.request', id}, '*'), id);
    await expect.poll(() => page.evaluate(id => (window as any).__publishedTest.requests
      .filter((request: any) => request.type === 'close-check.result' && request.id === id)
      .map((request: any) => request.state), id)).toEqual([state]);
  }
  expect(await page.evaluate(() => (window as any).portTrace.replies.find((row: any) => row.id === 'burst-64')))
    .toMatchObject({error:'quota-exceeded'});
});

test('a v1-only NIP-5D guest keeps its draft and receives no window prompt', async ({page}) => {
  await openPublished(page, 'early-theme');
  const body = page.frameLocator('#napplet').locator('body');
  await expect(body).toHaveText(/#(?:F5A04B|AA4708)/i);
  await body.evaluate(element => {
    element.textContent = 'Unsaved draft';
    window.addEventListener('message', event => {
      if (event.data?.type === 'hypergolic.closeCheck') {
        parent.postMessage({type:'hypergolic.closeCheck.result', id:event.data.id, state:'clean'}, '*');
      }
    });
  });
  await page.evaluate(() => window.postMessage({type:'hypergolic.close-check.request', id:'older'}, '*'));
  await expect.poll(() => page.evaluate(() => (window as any).__publishedTest.requests
    .find((request: any) => request.type === 'close-check.result')?.state)).toBe('unknown');
  await expect(body).toHaveText('Unsaved draft');
});

test('closing the guest channel retires its published frame', async ({page}) => {
  test.setTimeout(50_000);
  await tracePort(page, ['hypergolic.port.pong']);
  await page.addInitScript(() => {
    if (window === top) return;
    window.MessageChannel = class extends MessageChannel {
      constructor() {
        super();
        (window as any).finishSession = () => this.port1.close();
      }
    };
  });
  await openPublished(page, 'early-theme');
  const body = page.frameLocator('#napplet').locator('body');
  await expect(body).toHaveText(/#(?:F5A04B|AA4708)/i);
  if (!await page.evaluate(() => 'onclose' in MessagePort.prototype)) {
    await expect.poll(() => page.evaluate(() => (window as any).portTrace.requests.length), {timeout:15_000}).toBeGreaterThan(0);
  }
  await body.evaluate(() => (window as any).finishSession());
  await expect(page.locator('#napplet')).toHaveCount(0, {timeout:25_000});
  await expect(page.getByRole('alert')).toHaveText('The napplet could not be loaded.');
});

test('one private port serves multiple grants and delivers native account changes', async ({page}) => {
  await page.addInitScript(() => {
    const types: string[] = [];
    (window as any).windowMessages = types;
    window.addEventListener('message', event => {
      if (window === top ? event.source === document.querySelector('iframe')?.contentWindow : event.source === parent) {
        types.push(event.data?.type);
      }
    });
  });
  await openPublished(page, 'modern-services');
  const body = page.frameLocator('#napplet').locator('body');
  await expect(body).toHaveText('Services');
  const result = await body.evaluate(async () => {
    const api = (window as any).napplet;
    api.identity.onChanged((key: string) => {document.body.dataset.account = key;});
    const {binding} = await api.keys.registerAction({id:'game.pause', label:'Pause', defaultKey:'p'});
    api.keys.onAction('game.pause', () => {document.body.dataset.action = 'pause';});
    const pubkey = await api.identity.getPublicKey();
    const value = await api.storage.getItem('setting');
    const {schemes} = await api.resource.info();
    const {events} = await api.outbox.query({kinds:[1],limit:0});
    return {pubkey, value, schemes, events, binding, mediaAvailable:api.shell.supports('media')};
  });
  expect(result).toEqual({pubkey:'1'.repeat(64), value:'saved setting', schemes:['data'], events:[], binding:'P', mediaAvailable:false});
  await page.evaluate(() => (window as any).__publishedTest.accountSnapshot('2'.repeat(64)));
  await expect(body).toHaveAttribute('data-account', '2'.repeat(64));
  await page.evaluate(() => (window as any).__hypergolicInputActive(true));
  await body.click();
  await page.keyboard.press('p');
  await expect(body).toHaveAttribute('data-action', 'pause');
  expect(await page.evaluate(() => (window as any).windowMessages)).toEqual(['napplet.hello']);
  expect(await body.evaluate(() => (window as any).windowMessages.filter((type:string) => !type.startsWith('hypergolic.')))).toEqual([]);
});

test('an unknown native manifest format is rejected before mounting', async ({page}) => {
  await openPublished(page, 'invalid-format');
  await expect(page.getByRole('alert')).toBeVisible();
  await expect(page.locator('iframe')).toHaveCount(0);
});

test('a full-size artifact preserves Unicode scalars and raw newlines across chunks', async ({page}) => {
  await openPublished(page, 'unicode-full-chunk');
  await expect(page.frameLocator('#napplet').getByTestId('lab')).toHaveAttribute('data-ready', 'true');
});

test('published host works when an older WebView lacks URLSearchParams.size', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(URLSearchParams.prototype, 'size', { configurable: true, get: () => undefined });
  });
  await openPublished(page);
  await expect(page.locator('#napplet')).toHaveCount(1);
  await expect(page.frameLocator('#napplet').getByTestId('lab')).toHaveAttribute('data-ready', 'true');
  await expect.poll(() => page.evaluate(() => (window as any).__publishedTest.diagnostics)).toEqual([
    { type: 'ready', sessionId: generation },
  ]);
});

test('older WebView query counting still rejects unexpected published parameters', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(URLSearchParams.prototype, 'size', { configurable: true, get: () => undefined });
  });
  await openPublished(page, 'normal', '&unexpected=1');
  await expect(page.getByRole('alert')).toHaveText('The napplet could not be loaded.');
  await expect(page.locator('iframe')).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => (window as any).__publishedTest.diagnostics)).toEqual([
    { type: 'error', sessionId: generation, code: 'artifact-integrity' },
  ]);
  expect(await page.evaluate(() => (window as any).__publishedTest.requests.filter((request: any) => request.type === 'artifact.read'))).toEqual([]);
});

test('published snapshot uses its verified title and only the existing native grants',async({page})=>{
  await openPublished(page,'snapshot');
  const guest=await publishedGuest(page);
  await expect(page.locator('#napplet')).toHaveAttribute('title','Immutable snapshot');
  expect(await guest.evaluate(()=>(window as any).napplet.shell.supports('intent'))).toBe(false);
});

test('signed Routing Lab root handler receives the reviewed payload on its private port', async ({page}) => {
  await openPublished(page,'root-handler');
  await expect(page.locator('#napplet')).toHaveAttribute('title','Routing Lab root handler');
  const guest = page.frameLocator('#napplet');
  await expect(guest.locator('#status')).toHaveText('Waiting for a reviewed intent.');
  await page.evaluate(()=> (window as any).__publishedTest.pushIntent({type:'intent.deliver',delivery:{
    sender:'named-caller',archetype:'note',action:'open',convention:'napplet:note/open',payload:{text:'from caller'}}}));
  await expect(guest.locator('#status')).toHaveText('Received reviewed intent.');
  await expect(guest.locator('#delivery')).toHaveText(JSON.stringify({
    sender:'named-caller',archetype:'note',action:'open',convention:'napplet:note/open',payload:{text:'from caller'}}));
});

for(const mode of ['snapshot-mismatch','snapshot-title-change','snapshot-discovery','root-mismatch','root-publisher-mismatch','root-missing-format'] as const){
  test(`published artifact rejects ${mode} before guest mount`,async({page})=>{
    await openPublished(page,mode);
    await expect.poll(()=>page.evaluate(()=>(window as any).__publishedTest.diagnostics)).toEqual([
      {type:'error',code:'artifact-integrity',sessionId:generation},
    ]);
    await expect(page.locator('#napplet')).toHaveCount(0);
  });
}

test('published napplet streams verified bytes, gets theme only, and runs in an isolated frame', async ({ page }) => {
  await openPublished(page);
  await expect(page.locator('#napplet')).toHaveCount(1);
  await expect(page.frameLocator('#napplet').getByTestId('lab')).toHaveAttribute('data-ready', 'true');
  await expect(page.frameLocator('#napplet').getByTestId('theme-status')).toHaveText('Host colors');
  await expect.poll(() => page.evaluate(() => (window as any).__publishedTest.diagnostics)).toEqual([
    { type: 'ready', sessionId: generation },
  ]);
  const result = await page.locator('#napplet').evaluate((frame: HTMLIFrameElement) => ({
    sandbox: frame.getAttribute('sandbox'), src: frame.getAttribute('src'),
  }));
  expect(result).toEqual({ sandbox: 'allow-scripts', src: null });
  const guest = await publishedGuest(page);
  const domains = await guest.evaluate(() => ({
    theme: (window as any).napplet.shell.supports('theme'),
    relay: (window as any).napplet.shell.supports('relay'),
  }));
  expect(domains).toEqual({ theme: true, relay: false });
  const csp = await guest.locator('head > meta[http-equiv="Content-Security-Policy"]').evaluate(node => ({
    first: node === document.head.firstElementChild,
    content: node.getAttribute('content'),
  }));
  expect(csp.first).toBe(true);
  expect(csp.content).toContain("connect-src 'none'");
  const reads = await page.evaluate(() => (window as any).__publishedTest.requests.filter((item: any) => item.type === 'artifact.read'));
  expect(reads.length).toBeGreaterThan(0);
  expect(reads.map((item: any) => item.sequence)).toEqual(reads.map((_item: any, index: number) => index));
});

test('published runtime exposes only the bounded native-declared domains', async ({ page }) => {
  await openPublished(page, 'relay-domain');
  await expect(page.locator('#napplet')).toHaveCount(1);
  const guest = await publishedGuest(page);
  await expect.poll(() => guest.evaluate(() => (window as any).napplet.shell.supports('relay'))).toBe(true);
  expect(await guest.evaluate(() => (window as any).napplet.shell.supports('storage'))).toBe(false);
});

for (const mode of ['bad-hash', 'wrong-byte-length', 'replayed-sequence', 'unknown-domain'] as const) {
  test(`published ${mode} fails closed before creating the napplet frame`, async ({ page }) => {
    await openPublished(page, mode);
    await expect(page.getByRole('alert')).toHaveText('The napplet could not be loaded.');
    await expect.poll(() => page.evaluate(() => (window as any).__publishedTest.diagnostics)).toEqual([
      { type: 'error', sessionId: generation, code: 'artifact-integrity' },
    ]);
    await expect(page.locator('iframe')).toHaveCount(0);
  });
}

test('the first publisher script in a document with implied wrappers sees the namespace and leading policy', async ({page}) => {
  await openPublished(page, 'implied-wrappers');
  const welcome = page.frameLocator('#napplet').locator('body > #welcome');
  await expect(welcome).toHaveText('Ready');
  expect(await welcome.evaluate(() => (window as any).firstScript)).toEqual({
    api: true, theme: true, relay: false, unknown: false, services: [], policy: 'Content-Security-Policy', title: 'Field guide',
  });
});

test('trusted media prelude preserves the leading CSP in a valid attributed uppercase published head',async({page})=>{
  await openPublished(page,'attributed-head');
  await expect(page.frameLocator('#napplet').getByTestId('lab')).toHaveAttribute('data-ready','true');
  const guest = await publishedGuest(page);
  expect(await guest.evaluate(()=>document.head.firstElementChild?.getAttribute('http-equiv'))).toBe('Content-Security-Policy');
});

test('the published head keeps trusted bootstraps and CSP ahead of publisher content after comments', async ({page}) => {
  const requests: string[] = [];
  await page.route('**/prefix-network-probe', route => {
    requests.push(route.request().url());
    return route.fulfill({body: 'probe', headers: {'access-control-allow-origin': '*'}});
  });
  await openPublished(page, 'commented-head');
  const guest = await publishedGuest(page);
  await expect.poll(() => guest.evaluate(() => (window as any).prefixProbe)).toEqual({
    sdk: true, support: false, outcome: 'blocked',
  });
  expect(await guest.evaluate(() => document.head.firstElementChild?.getAttribute('content'))).toContain("connect-src 'none'");
  expect(requests).toEqual([]);
});

test('a malformed comment cannot hide publisher execution before trusted CSP', async ({page}) => {
  const requests: string[] = [];
  await page.route('**/prefix-network-probe', route => {
    requests.push(route.request().url());
    return route.fulfill({body: 'probe'});
  });
  await openPublished(page, 'unsafe-head-comment');
  await expect(page.getByRole('alert')).toHaveText('The napplet could not be loaded.');
  await expect(page.locator('iframe')).toHaveCount(0);
  expect(requests).toEqual([]);
});

for (const mode of ['upload-domain', 'all-domains'] as const) {
  test(`published ${mode} preserves native-declared access through artifact verification`, async ({page}) => {
    await openPublished(page, mode);
    await expect.poll(() => page.evaluate(() => (window as any).__publishedTest.diagnostics)).toEqual([{type: 'ready', sessionId: generation}]);
    const guest = await publishedGuest(page);
    await expect.poll(() => guest.evaluate(() => (window as any).napplet.shell.supports('upload'))).toBe(true);
    expect(await guest.evaluate(() => (window as any).napplet.shell.supports('resource'))).toBe(mode === 'all-domains');
    expect(await guest.evaluate(() => (window as any).napplet.shell.supports('link'))).toBe(mode === 'all-domains');
    expect(await guest.evaluate(() => (window as any).napplet.shell.supports('inc'))).toBe(mode === 'all-domains');
    for (const domain of ['intent','notify','config']) expect(await guest.evaluate(domain => (window as any).napplet.shell.supports(domain), domain)).toBe(mode === 'all-domains');
  });
}


test('verified-byte published runtime exposes Outbox only from native grants and carries real SDK read/publication rejection', async ({page}) => {
  await openPublished(page, 'outbox-domain');
  const guest = await publishedGuest(page);
  await expect.poll(() => guest.evaluate(() => (window as any).napplet.shell.supports('outbox'))).toBe(true);
  expect(await guest.evaluate(() => (window as any).napplet.outbox.query({kinds: [1], limit: 0}))).toMatchObject({type: 'outbox.query.result', events: []});
  expect(await guest.evaluate(() => (window as any).napplet.outbox.publish({kind: 1, created_at: 1_800_000_000, tags: [], content: 'published admission fixture'}, {toOutbox: false, relays: ['wss://relay.example.org']}))).toMatchObject({type: 'outbox.publish.result', ok: false, error: 'user rejected'});
  const calls = await page.evaluate(() => (window as any).__publishedTest.requests.filter((x: any) => x.type === 'capability').map((x: any) => JSON.parse(x.message)));
  expect(calls.map((x: any) => x.type)).toEqual(['outbox.query', 'outbox.publish']);
  expect(calls[1].options).toMatchObject({toOutbox: false, relays: ['wss://relay.example.org']});
});
test('URL parameters cannot grant published Outbox or bypass the exact native artifact path', async ({page}) => {
  await openPublished(page, 'normal', '&domains=outbox,relay,theme');
  await expect.poll(() => page.evaluate(() => (window as any).__publishedTest.diagnostics)).toEqual([{type: 'error', code: 'artifact-integrity', sessionId: generation}]);
  await expect(page.locator('#napplet')).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).__publishedTest.requests)).toHaveLength(1);
});
test('an Outbox-only native grant exposes Outbox while raw Relay stays denied', async ({page}) => {
  await openPublished(page, 'outbox-only');
  const guest = await publishedGuest(page);
  expect(await guest.evaluate(() => (window as any).napplet.shell.supports('outbox'))).toBe(true);
  expect(await guest.evaluate(() => (window as any).napplet.shell.supports('relay'))).toBe(false);
  await guest.evaluate(() => {
    parent.postMessage({type: 'relay.query', id: 'ungranted-relay', filters: [{kinds: [1], limit: 0}]}, '*');
  });
  expect(await guest.evaluate(() => (window as any).napplet.outbox.query({kinds: [1], limit: 0})))
    .toMatchObject({type: 'outbox.query.result', events: []});
  const calls = await page.evaluate(() => (window as any).__publishedTest.requests.filter((x: any) => x.type === 'capability'));
  expect(calls.map((x: any) => JSON.parse(x.message).type)).toEqual(['outbox.query']);
});


// Real Approval Lab SDK, verified-byte bootstrap, Kehto and native client.
// Native artifact transport, grants and replies are doubled; no signing or network.
async function submitPublishedApproval(page: Page) {
  await openPublished(page, 'published-approval');
  const ui = page.frameLocator('#napplet');
  await expect(ui.locator('#identity-status')).toHaveText('Identity connected');
  await ui.locator('#content').fill('published delayed approval');
  await ui.locator('#send').click();
  await expect.poll(() => page.evaluate(() => (window as any).__publishedTest.requests
    .filter((entry: any) => entry.type === 'capability' && JSON.parse(entry.message).type === 'relay.publish').length)).toBe(1);
  return ui;
}

async function publishedApprovalCalls(page: Page) {
  return page.evaluate(() => (window as any).__publishedTest.requests
    .filter((entry: any) => entry.type === 'capability' && JSON.parse(entry.message).type === 'relay.publish'));
}

test('published Relay promptly rejects a missing timestamp without opening native approval', async ({page}) => {
  await openPublished(page, 'relay-domain');
  const guest = await publishedGuest(page);
  await guest.evaluate(() => {
    const state = window as any;
    state.napplet.relay.publish({kind: 1, content: 'Invalid unsigned note', tags: []}).then(
      () => { state.__publishOutcome = 'unexpected success'; },
      (error: Error) => { state.__publishOutcome = error.message; });
  });
  await expect.poll(() => guest.evaluate(() => (window as any).__publishOutcome), {timeout: 2_000})
    .toBe('Invalid event template.');

  await guest.evaluate(() => {
    const state = window as any;
    state.__invalidPublishReplies = [];
    addEventListener('message', event => {
      if (event.source === parent && event.data?.type === 'relay.publish.result') {
        state.__invalidPublishReplies.push(event.data.id);
      }
    });
    parent.postMessage({type: 'relay.publish', id: 'é'.repeat(65), event: {}}, '*');
  });
  await page.evaluate(() => {
    const source = document.querySelector<HTMLIFrameElement>('#napplet')?.contentWindow;
    window.dispatchEvent(new MessageEvent('message', {
      source, data: {type: 'relay.publish', id: 'synthetic-publish', event: {}},
    }));
  });
  await guest.evaluate(() => (window as any).napplet.theme.get());
  expect(await guest.evaluate(() => (window as any).__invalidPublishReplies)).toEqual([]);
  expect(await publishedApprovalCalls(page)).toEqual([]);
});

test('published Upload promptly rejects malformed requests before native staging', async ({page}) => {
  await openPublished(page, 'upload-domain');
  const guest = await publishedGuest(page);
  await guest.evaluate(() => {
    const state = window as any;
    const fail = (error: Error) => error.message;
    void Promise.all([
      state.napplet.upload.upload({data: new Uint8Array([1])}).catch(fail),
      state.napplet.upload.upload({data: new ArrayBuffer(1), rail: 'nip96'}).catch(fail),
    ]).then(failures => { state.__uploadFailures = failures; });
  });
  await expect.poll(() => guest.evaluate(() => (window as any).__uploadFailures), {timeout: 2_000}).toEqual(['invalid request', 'unsupported rail']);
  expect(await page.evaluate(() => (window as any).__publishedTest.requests
    .filter((entry: any) => entry.type === 'capability' && JSON.parse(entry.message).type.startsWith('upload.')))).toEqual([]);
});

test('published Approval Lab SDK survives both short deadlines and receives one correlated delayed denial', async ({page}) => {
  await page.clock.install({time: new Date('2026-01-01T00:00:00Z')});
  await page.clock.pauseAt(new Date('2026-01-01T00:00:01Z'));
  const ui = await submitPublishedApproval(page);
  const original = await publishedApprovalCalls(page);
  const guest = page.frames().find(frame => frame.parentFrame() === page.mainFrame())!;
  await guest.evaluate(() => {
    const state = window as any;
    state.__shortRead = 'pending';
    state.napplet.relay.query({kinds: [1], limit: 0}).then(
      () => { state.__shortRead = 'settled'; },
      () => { state.__shortRead = 'settled'; });
  });
  await expect.poll(() => page.evaluate(() => (window as any).__publishedTest.requests
    .filter((entry: any) => entry.type === 'capability' && JSON.parse(entry.message).type === 'relay.query').length)).toBe(1);
  await page.clock.fastForward(28_000);
  expect(await guest.evaluate(() => (window as any).__shortRead)).toBe('settled');
  await expect(ui.locator('.request[data-sequence="1"]')).toHaveAttribute('data-state', 'sending');
  await page.clock.fastForward(3_000);
  await expect(ui.locator('#status')).toHaveText('Request 1 captured and sent to the shell.');
  await expect(ui.locator('.request[data-sequence="1"]')).toHaveAttribute('data-state', 'sending');
  expect(await publishedApprovalCalls(page)).toEqual(original);
  await page.evaluate(() => {
    const state = (window as any).__publishedTest;
    const envelope = state.requests.find((entry: any) => entry.type === 'capability' && JSON.parse(entry.message).type === 'relay.publish');
    const wire = JSON.parse(envelope.message);
    const denied = {type: 'relay.publish.result', id: wire.id, ok: false, error: 'user rejected'};
    state.reply(envelope.sequence, denied);
    state.reply(envelope.sequence, denied); // Duplicate does not settle/retry twice.
  });
  await expect(ui.locator('.request[data-sequence="1"] .event-id')).toHaveText('user rejected');
  await expect(ui.locator('#status')).toHaveText('Request 1 failed. No automatic retry.');
  await expect(ui.locator('#pending')).toHaveText('0');
  expect(await publishedApprovalCalls(page)).toEqual(original);
});

test('published Approval Lab remains bounded by the original 660-second response deadline', async ({page}) => {
  await page.clock.install({time: new Date('2026-01-01T00:00:00Z')});
  await page.clock.pauseAt(new Date('2026-01-01T00:00:01Z'));
  const ui = await submitPublishedApproval(page);
  const original = await publishedApprovalCalls(page);
  await page.clock.fastForward(659_999);
  await expect(ui.locator('.request[data-sequence="1"]')).toHaveAttribute('data-state', 'sending');
  await page.clock.fastForward(2);
  await expect(ui.locator('.request[data-sequence="1"]')).toHaveAttribute('data-state', 'failed');
  await expect(ui.locator('#pending')).toHaveText('0');
  expect(await publishedApprovalCalls(page)).toEqual(original);
});

test('verified Intent-only guest invokes modern URIs through the existing native request', async ({page}) => {
  await openPublished(page, 'intent-only');
  await expect(page.frameLocator('#napplet').locator('#deliveries')).toBeAttached();
  const guest = page.frames().find(frame => frame.parentFrame() === page.mainFrame())!;
  const results = await guest.evaluate(async () => {
    const {intent, inc} = (window as any).napplet;
    const outcomes = await Promise.all([
      intent.invoke('napplet:napptest/open?msg=hello%2Bworld'),
      intent.open('napplet:napptest/open?msg=hello+world'),
    ]);
    const rejected = [];
    for (const call of [
      () => intent.invoke('napplet:napptest/open?msg=one&%6dsg=two'),
      () => intent.invoke('napplet:napptest/open?msg=one', {payload: {msg: 'two'}}),
      () => intent.open('napplet:napptest/edit'),
      () => intent.invoke('napplet:napptest/open?msg=%xx'),
      () => intent.invoke('napplet:napptest/open#untrusted-hint'),
    ]) {
      try { await call(); rejected.push(false); } catch { rejected.push(true); }
    }
    return {outcomes, rejected, exposesInc: inc !== undefined};
  });
  const accepted = {ok: true, archetype: 'napptest', action: 'open', convention: 'napplet:napptest/open', handler: 'native-handler'};
  expect(results).toEqual({outcomes: [accepted, accepted], rejected: [true, true, true, true, true], exposesInc: false});
  const requests = await page.evaluate(() => (window as any).__publishedTest.requests
    .filter((value: any) => value.type === 'capability').map((value: any) => JSON.parse(value.message).message)
    .filter((value: any) => value.type === 'intent.invoke').map((value: any) => value.request));
  const normalized = {archetype: 'napptest', action: 'open', convention: 'napplet:napptest/open', payload: {msg: 'hello+world'}};
  expect(requests).toEqual([normalized, normalized]);
});

for (const mode of ['intent-only','modern-intent'] as const) {
  test(`Intent normalizes signed address hints in the ${mode} binding`, async ({page}) => {
    await openPublished(page, mode);
    const output = page.frameLocator('#napplet').locator('#deliveries');
    await expect(output).toBeAttached();
    const pubkey = '1'.repeat(64), identifier = 'Case:Preserved', relays = ['wss://relay.example'];
    const hint = {address:`35129:${pubkey}:${identifier}`, relays};
    const fragment = naddrEncode({kind:35129,pubkey,identifier,relays});
    const root = naddrEncode({kind:15129,pubkey,identifier:''});
    const outcomes = await output.evaluate(async (_, {fragment, root, hint}) => {
      const {intent} = (window as any).napplet;
      const normalized = [
        await intent.invoke(`napplet:napptest/open?text=a+b&empty=#${fragment}`),
        await intent.open(`napplet:napptest/open#${fragment}`, {payload:{explicit:true}}),
        await intent.invoke('napplet:napptest/open', {handler:'choose', handlerHint:hint}),
      ];
      const rejected = [];
      for (const invoke of [
        () => intent.invoke(`napplet:napptest/open#${root}`),
        () => intent.invoke(`napplet:napptest/open#${fragment}a`),
        () => intent.invoke(`napplet:napptest/open#${fragment}`, {handlerHint:hint}),
        () => intent.invoke(`napplet:napptest/open?text=%XX#${fragment}`),
        () => intent.invoke(`napplet:napptest/open?text=x#${fragment}`, {payload:{explicit:true}}),
        () => intent.invoke('napplet:napptest/open', {handlerHint:{address:'35129:short:app'}}),
      ]) {
        try {await invoke(); rejected.push(false);} catch {rejected.push(true);}
      }
      return {normalized, rejected};
    }, {fragment, root, hint});
    expect(outcomes.normalized.every((result: any) => result.ok)).toBe(true);
    expect(outcomes.rejected).toEqual([true,true,true,true,true,true]);
    const native = await page.evaluate(() => (window as any).__publishedTest.requests
      .filter((value: any) => value.type === 'capability').map((value: any) => JSON.parse(value.message).message)
      .filter((value: any) => value.type === 'intent.invoke').map((value: any) => value.request));
    const convention = {archetype:'napptest', action:'open', convention:'napplet:napptest/open'};
    expect(native).toEqual([
      {...convention, handlerHint:hint, payload:{text:'a+b', empty:''}},
      {...convention, handlerHint:hint, payload:{explicit:true}},
      {...convention, handler:'choose', handlerHint:hint},
    ]);
  });
}

test('modern Intent buffers deliveries and returns credits on its one bootstrap port', async ({page}) => {
  await page.addInitScript(() => {
    if (window !== top) return;
    const events: string[] = [];
    (window as any).intentWindowEvents = events;
    window.addEventListener('message', event => {
      if (event.source === document.querySelector('iframe')?.contentWindow) events.push(event.data.type);
    });
  });
  await openPublished(page, 'modern-intent');
  const output = page.frameLocator('#napplet').locator('#deliveries');
  await expect(output).toBeAttached();
  await expect.poll(() => page.evaluate(() => (window as any).__publishedTest.requests.some((request:any) =>
    request.type === 'capability' && JSON.parse(request.message).message?.type === 'routing.__register'))).toBe(true);
  const credits = () => page.evaluate(() => (window as any).__publishedTest.requests.filter((r:any) => r.type === 'routing-ack').length);
  const offered = await page.evaluate(() => [1,2,3,4,5].map(index => (window as any).__publishedTest.offerIntent({
    type:'intent.deliver', delivery:{sender:'example-caller', archetype:'napptest', action:'open',
      convention:'napplet:napptest/open', payload:{index}},
  })));
  expect(offered).toEqual([true,true,true,true,false]);
  expect(await credits()).toBe(0);
  await output.evaluate(element => {
    (window as any).napplet.intent.onDelivery((delivery:any) => { element.textContent += String(delivery.payload.index); });
  });
  await expect(output).toHaveText('1234');
  await expect.poll(credits).toBe(4);
  const invoked = await output.evaluate(() => (window as any).napplet.intent.invoke('napplet:napptest/open'));
  expect(invoked).toMatchObject({ok:true, handler:'native-handler'});
  expect(await page.evaluate(() => (window as any).intentWindowEvents)).toEqual(['napplet.hello']);
});

test('verified Intent-only guest holds four credits until consumption and cannot forge a receipt', async ({page}) => {
  await openPublished(page, 'intent-only');
  const output = page.frameLocator('#napplet').locator('#deliveries');
  await expect(output).toBeAttached();
  const guest = page.frames().find(frame => frame.parentFrame() === page.mainFrame())!;
  const nativeAcks = () => page.evaluate(() => (window as any).__publishedTest.requests.filter((value: any) => value.type === 'routing-ack').length);
  await expect.poll(() => page.evaluate(() => (window as any).__publishedTest.requests.some((value: any) =>
    value.type === 'capability' && JSON.parse(value.message).message?.type === 'routing.__register'))).toBe(true);
  const valid = {type: 'intent.deliver', delivery: {sender: 'native-attested-caller', archetype: 'napptest', action: 'open',
    convention: 'napplet:napptest/open', payload: {msg: 'hello+world'}}};
  await guest.evaluate(message => {
    window.dispatchEvent(new MessageEvent('message', {source: parent, data: message}));
    window.postMessage(message, '*');
    parent.postMessage(message, '*');
    const forged = new MessageChannel();
    parent.postMessage({type: 'hypergolic.intent.delivery-port'}, '*', [forged.port2]);
    forged.port1.postMessage(1);
  }, valid);
  const admitted = await page.evaluate(message => {
    const host = (window as any).__publishedTest;
    host.pushIntent(message, 'wrong-generation');
    host.pushIntent({...message, delivery: {...message.delivery, convention: 'napplet:wrong/open'}});
    return [1, 2, 3, 4, 5].map(index => host.offerIntent({...message, delivery: {...message.delivery, payload: {index}}}));
  }, valid);
  expect(admitted).toEqual([true, true, true, true, false]);
  expect(await nativeAcks()).toBe(0);
  await guest.evaluate(() => {
    const subscription = (window as any).napplet.intent.onDelivery((delivery: {payload: {index: number}}) => {
      document.getElementById('deliveries')!.textContent += String(delivery.payload.index);
      if (delivery.payload.index === 2) throw Error('Guest callback failed after invocation');
    });
    subscription.close();
  });
  await expect(output).toHaveText('1234');
  await expect.poll(nativeAcks).toBe(4);
  expect(await page.evaluate(message => (window as any).__publishedTest.offerIntent(message), valid)).toBe(true);
  expect(await nativeAcks()).toBe(4);
  await guest.evaluate(() => (window as any).napplet.intent.onDelivery((delivery: {payload: {msg: string}}) => {
    document.getElementById('deliveries')!.textContent += delivery.payload.msg;
  }));
  await expect(output).toHaveText('1234hello+world');
  await expect.poll(nativeAcks).toBe(5);
});

test('Keys dispatches real focused hardware shortcuts and scopes its action list', async ({page, browserName}) => {
  await openPublished(page, 'keys-domain');
  const guest = await publishedGuest(page);
  const state = await guest.evaluate(async () => {
    const keys = (window as any).napplet.keys;
    (window as any).keyActions = [];
    window.addEventListener('message', event => {
      if (event.isTrusted && event.source === parent && event.data?.type === 'hypergolic.private.media-active') {
        (window as any).keysActive = event.data.inputActive;
      }
    });
    const id = 'test-keys-registration';
    Object.defineProperty(crypto, 'randomUUID', {configurable: true, value: () => id});
    let pending: Promise<{binding?: string}>;
    try {
      pending = keys.registerAction({id: 'game.shoot', label: 'Shoot', defaultKey: 'Space'});
      window.dispatchEvent(new MessageEvent('message', {source: parent, data: {
        type: 'keys.registerAction.result', id, actionId: 'game.shoot', binding: 'B',
      }}));
    } finally {
      Reflect.deleteProperty(crypto, 'randomUUID');
    }
    const first = await pending;
    keys.onAction('game.shoot', () => (window as any).keyActions.push('shoot'));
    const second = await keys.registerAction({id: 'game.pause', label: 'Pause', defaultKey: 'p'});
    const spaceCollision = await keys.registerAction({id: 'game.other-space', label: 'Other space', defaultKey: ' '});
    keys.onAction('game.pause', () => (window as any).keyActions.push('pause'));
    const reserved = await keys.registerAction({id: 'game.tab', label: 'Tab', defaultKey: 'Tab'});
    const collision = await keys.registerAction({id: 'game.other', label: 'Other', defaultKey: 'p'});
    let duplicate = false;
    try { await keys.registerAction({id: 'game.pause', label: 'Duplicate'}); } catch { duplicate = true; }
    const surface = document.createElement('canvas');
    surface.tabIndex = 0;
    surface.dataset.testid = 'keys-surface';
    const editor = document.createElement('input');
    editor.dataset.testid = 'keys-editor';
    document.body.prepend(surface, editor);
    return {first, second, spaceCollision, reserved, collision, duplicate};
  });
  expect(state.first.binding).toBe(' ');
  expect(state.second.binding).toBe('P');
  expect(state.spaceCollision.binding).toBeUndefined();
  expect(state.reserved.binding).toBeUndefined();
  expect(state.collision.binding).toBeUndefined();
  expect(state.duplicate).toBe(true);
  const actions = () => guest.evaluate(() => (window as any).keyActions);
  const surface = guest.getByTestId('keys-surface');
  const editor = guest.getByTestId('keys-editor');
  await surface.focus();
  await page.keyboard.press('p');
  expect(await actions()).toEqual([]);
  await page.evaluate(() => (window as any).__hypergolicMediaActive(true));
  await expect.poll(() => guest.evaluate(() => (window as any).keysActive)).toBe(true);
  await guest.evaluate(() => {
    document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', {key: 'p', bubbles: true}));
    window.dispatchEvent(new MessageEvent('message', {source: parent, data: {type: 'keys.action', actionId: 'game.shoot'}}));
  });
  expect(await actions()).toEqual([]);
  await page.keyboard.press('p');
  await page.keyboard.press('Space');
  expect(await actions()).toEqual(['pause', 'shoot']);
  await editor.focus();
  await page.keyboard.press('p');
  await expect(editor).toHaveValue('p');
  expect(await actions()).toEqual(['pause', 'shoot']);
  await surface.focus();
  await page.evaluate(() => {
    const guestWindow = document.querySelector('iframe')!.contentWindow;
    (window as any).keyForwards = [];
    window.addEventListener('message', event => {
      if (event.source === guestWindow && event.data?.type === 'keys.forward') (window as any).keyForwards.push(event.data);
    });
  });
  await page.keyboard.press('Control+;');
  await expect.poll(() => page.evaluate(() => (window as any).keyForwards)).toEqual([
    {type: 'keys.forward', key: ';', code: 'Semicolon', ctrl: true, shift: false, alt: false, meta: false},
  ]);
  await editor.focus();
  await page.keyboard.press('Control+;');
  await surface.focus();
  await page.keyboard.press('Control+l');
  await page.keyboard.press('Control+p');
  await page.keyboard.press('Escape');
  expect(await page.evaluate(() => (window as any).keyForwards)).toHaveLength(1);
  expect(await actions()).toEqual(['pause', 'shoot']);
  if (browserName === 'chromium') {
    // DevTools emits a trusted Android/IME-style Process keydown (keyCode 229).
    await guest.evaluate(() => document.addEventListener('keydown', event => {
      (window as any).imeProbe = {trusted: event.isTrusted, code: event.keyCode};
    }, {once: true}));
    const session = await page.context().newCDPSession(page);
    await session.send('Input.dispatchKeyEvent', {type: 'rawKeyDown', key: 'p', code: 'KeyP', windowsVirtualKeyCode: 229});
    await session.send('Input.dispatchKeyEvent', {type: 'keyUp', key: 'p', code: 'KeyP', windowsVirtualKeyCode: 229});
    await session.detach();
    expect(await guest.evaluate(() => (window as any).imeProbe)).toEqual({trusted: true, code: 229});
    expect(await actions()).toEqual(['pause', 'shoot']);
  }

  await page.evaluate(() => (window as any).__hypergolicMediaActive(false));
  await expect.poll(() => guest.evaluate(() => (window as any).keysActive)).toBe(false);
  await page.keyboard.press('p');
  expect(await actions()).toEqual(['pause', 'shoot']);
  await page.evaluate(() => (window as any).__hypergolicMediaActive(true));
  await expect.poll(() => guest.evaluate(() => (window as any).keysActive)).toBe(true);
  await guest.evaluate(() => (window as any).napplet.keys.unregisterAction('game.pause'));
  await page.keyboard.press('p');
  expect(await actions()).toEqual(['pause', 'shoot']);
  expect(await guest.evaluate(async () => (await (window as any).napplet.keys.registerAction({
    id: 'game.new-pause', label: 'New pause', defaultKey: 'p',
  })).binding)).toBe('P');

  await guest.evaluate(() => location.replace('about:blank'));
  await expect(page.locator('#napplet')).toHaveCount(0);
});

test('Keys leaves a competing guest unbound and releases its full snapshot for a new registration', async ({context}) => {
  const first = await context.newPage();
  const second = await context.newPage();
  const held = new Map<string, string>();
  const reserve = ({sessionId, message:{key, lease, claim}}: KeyBindingCall) => {
    const owner = sessionId + ':' + lease;
    if (!claim) {
      if (held.get(key) === owner) held.delete(key);
      return false;
    }
    if (held.has(key)) return false;
    held.set(key, owner);
    return true;
  };
  await openPublished(first, 'keys-domain', '', generation, reserve);
  await openPublished(second, 'keys-domain', '', '12345678-1234-1234-1234-123456789abd', reserve);
  const a = (await publishedGuest(first)).locator('body');
  const b = (await publishedGuest(second)).locator('body');
  await a.evaluate(() => {
    window.addEventListener('message', event => {
      if (event.isTrusted && event.source === parent && event.data?.type === 'keys.bindings') {
        document.body.dataset.bindings = JSON.stringify(event.data.bindings);
      }
    });
  });
  const register = (body: typeof a, id: string, key: string) => body.evaluate(async (_, {id, key}) => {
    const {actionId, binding} = await (window as any).napplet.keys.registerAction({id, label:id, defaultKey:key});
    return {actionId, ...(binding === undefined ? {} : {binding})};
  }, {id, key});
  expect(await register(a, 'first', 'p')).toEqual({actionId:'first', binding:'P'});
  expect(await register(a, 'other', 'q')).toEqual({actionId:'other', binding:'Q'});
  expect(await register(b, 'second', 'P')).toEqual({actionId:'second'});
  await b.evaluate(() => (window as any).napplet.keys.unregisterAction('second'));
  expect(await register(b, 'second', 'p')).toEqual({actionId:'second'});
  await a.evaluate(() => (window as any).napplet.keys.unregisterAction('first'));
  await expect.poll(() => held.has('P')).toBe(false);
  expect(held.has('Q')).toBe(true);
  await expect(a).toHaveAttribute('data-bindings', JSON.stringify([{actionId:'other', key:'Q'}]));
  await b.evaluate(() => (window as any).napplet.keys.unregisterAction('second'));
  expect(await register(b, 'second', 'p')).toEqual({actionId:'second', binding:'P'});
  expect(await register(b, 'other', 'q')).toEqual({actionId:'other'});
});

test('Keys preserves typing in closed shadow editors and captures ordinary body fallback', async ({page}) => {
  await openPublished(page, 'keys-domain');
  const guest = await publishedGuest(page);
  await guest.evaluate(async () => {
    const state = window as any;
    state.actions = 0;
    window.addEventListener('message', event => {
      if (event.isTrusted && event.source === parent && event.data?.type === 'hypergolic.private.media-active') {
        state.keysActive = event.data.inputActive;
      }
    });
    // Capture the genuine selector for the assertion, then replace it before
    // the guest first accesses the lazily created Keys API.
    const nativeMatches = Element.prototype.matches;
    state.nativeMatches = nativeMatches;
    Element.prototype.matches = function (selector) {
      return this === document.body && selector === ':focus' ? false : nativeMatches.call(this,selector);
    };
    const {keys} = state.napplet;
    await keys.registerAction({id: 'game.action', label: 'Action', defaultKey: 's'});
    keys.onAction('game.action', () => state.actions++);

    const plain = document.createElement('div');
    plain.tabIndex = 0;
    document.body.prepend(plain);
    const programmatic = document.createElement('div');
    programmatic.id = 'keys-programmatic';
    document.body.prepend(programmatic);
    const programmaticInput = document.createElement('input');
    programmatic.attachShadow({mode:'closed'}).append(programmaticInput);
    const inputs: Record<string, HTMLInputElement | null> = {
      programmatic: programmaticInput, declarative: null, body: null,
    };
    state.closedInputs = inputs;
    customElements.define('keys-declarative-editor', class extends HTMLElement {
      constructor() {
        super();
        const root = this.attachInternals().shadowRoot;
        if (root?.mode !== 'closed') throw Error('Expected parser-created closed shadow root');
        inputs.declarative = root.querySelector('input');
      }
    });
    plain.focus();
  });
  await page.evaluate(() => (window as any).__hypergolicMediaActive(true));
  await expect.poll(() => guest.evaluate(() => (window as any).keysActive)).toBe(true);
  const actions = () => guest.evaluate(() => (window as any).actions);
  await page.keyboard.press('s');
  expect(await actions()).toBe(0);

  await guest.evaluate(() => (document.activeElement as HTMLElement).blur());
  expect(await guest.evaluate(() => [document.hasFocus(), document.activeElement === document.body,
    document.body.matches(':focus')])).toEqual([true, true, false]);
  await page.keyboard.press('s');
  expect(await actions()).toBe(1);

  for (const editor of ['programmatic','declarative']) {
    const active = await guest.evaluate(name => {
      (window as any).closedInputs[name].focus();
      return document.activeElement?.id;
    }, editor);
    expect(active).toBe(`keys-${editor}`);
    await page.keyboard.press('s');
    expect(await guest.evaluate(name => (window as any).closedInputs[name].value,editor)).toBe('s');
    expect(await actions()).toBe(1);
  }

  expect(await guest.evaluate(() => {
    const input = document.createElement('input');
    document.body.attachShadow({mode:'closed'}).append(input);
    (window as any).closedInputs.body = input;
    input.focus();
    return [document.activeElement === document.body,
      (window as any).nativeMatches.call(document.body, ':focus')];
  })).toEqual([true, true]);
  await page.keyboard.press('s');
  expect(await guest.evaluate(() => (window as any).closedInputs.body.value)).toBe('s');
  expect(await actions()).toBe(1);
});

test('Keys allows a focused native button shortcut and preserves its Space activation and editor input', async ({page}) => {
  await openPublished(page, 'keys-domain');
  const guest = await publishedGuest(page);
  await guest.evaluate(async () => {
    const state = window as any;
    state.buttonActions = [];
    state.buttonClicks = 0;
    window.addEventListener('message', event => {
      if (event.isTrusted && event.source === parent && event.data?.type === 'hypergolic.private.media-active') {
        state.keysActive = event.data.inputActive;
      }
    });
    const {keys} = state.napplet;
    await keys.registerAction({id:'game.pause', label:'Pause', defaultKey:'p'});
    await keys.registerAction({id:'game.shoot', label:'Shoot', defaultKey:' '});
    keys.onAction('game.pause', () => state.buttonActions.push('pause'));
    keys.onAction('game.shoot', () => state.buttonActions.push('shoot'));

    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = 'Resume game';
    button.dataset.testid = 'keys-resume';
    button.addEventListener('click', () => state.buttonClicks++);
    document.body.prepend(button);
    button.focus();
  });
  await page.evaluate(() => (window as any).__hypergolicMediaActive(true));
  await expect.poll(() => guest.evaluate(() => (window as any).keysActive)).toBe(true);
  const observation = () => guest.evaluate(() => {
    const {buttonActions,buttonClicks} = window as any;
    return {buttonActions,buttonClicks};
  });
  await page.keyboard.press('p');
  expect(await observation()).toEqual({buttonActions:['pause'],buttonClicks:0});
  await page.keyboard.press('Space');
  expect(await observation()).toEqual({buttonActions:['pause'],buttonClicks:1});

  await guest.evaluate(() => {
    const editor = document.createElement('input');
    editor.dataset.testid = 'keys-nested-editor';
    document.querySelector('[data-testid="keys-resume"]')!.append(editor);
    editor.focus();
  });
  const editor = guest.getByTestId('keys-nested-editor');
  await expect(editor).toBeFocused();
  await page.keyboard.press('p');
  await expect(editor).toHaveValue('p');
  expect(await observation()).toEqual({buttonActions:['pause'],buttonClicks:1});
});

test('ungranted Keys remains absent and raw requests get no reply', async ({page}) => {
  await openPublished(page);
  const guest = await publishedGuest(page);
  const supported = await guest.evaluate(() => {
    window.addEventListener('message', event => {
      if (event.data?.type === 'keys.registerAction.result') (window as any).gotUnapprovedKeys = true;
    });
    parent.postMessage({type: 'keys.registerAction', id: 'raw', action: {id: 'game.shoot', label: 'Shoot'}}, '*');
    return (window as any).napplet.shell.supports('keys') || Boolean((window as any).napplet.keys);
  });
  expect(supported).toBe(false);
  await guest.evaluate(() => (window as any).napplet.shell.ready());
  expect(await guest.evaluate(() => (window as any).gotUnapprovedKeys)).toBeUndefined();
});

test('application-data native chunk context reaches actual runtime and cached guest onReady without Relay inference',async({page})=>{
  await openPublished(page,'soy-policy');const frame=await publishedGuest(page);
  const result=await frame.evaluate(async()=>{const api=(window as any).napplet.shell;const ready=await api.ready();let cached:any;api.onReady((value:any)=>{cached=value;});return {ready,cached};});
  expect(result.ready.capabilities.domains).toEqual(['shell','identity','theme','outbox']);expect(result.ready.capabilities.appData).toMatchObject({profile:'soy.app-data/1',maxContentBytes:3072,relays:['wss://relay.damus.io'],defaultRelays:['wss://relay.damus.io']});expect(result.cached).toEqual(result.ready);
});
test('application-data policy changes across native artifact chunks reject mount before guest startup',async({page})=>{
  await openPublished(page,'soy-policy-change');await expect(page.getByRole('alert')).toHaveText('The napplet could not be loaded.');await expect(page.locator('#napplet')).toHaveCount(0);
});

for (const mode of ['file-documents','file-documents-legacy'] as const) {
test(`published documents persist through ${mode} and preserve revision preconditions`, async ({page}) => {
  const {DiskSQLite, registration} = await import('../../tests/storage/harness.ts');
  const {openShellDatabase} = await import('../../src/storage/database.ts');
  const disk = new DiskSQLite();
  const database = await openShellDatabase(disk,'android');
  try {
    const {dispatchFile} = await import('../../src/files/file-broker.ts');
    const {createFileWatches} = await import('../../src/files/file-watches.ts');
    const owner = {...registration(),fixture:'published',domains:['fs'],generation:'files',epoch:1,sessionId:'files',fsProfile:'documents-tree-v1' as const};
    const watches = createFileWatches(database,owner,() => crypto.randomUUID());
    await page.exposeFunction('fileOperation',(request:Record<string,unknown>) =>
      ['fs.watch','fs.unwatch','fs.__changes'].includes(String(request.type))
        ? watches.dispatch(request,() => {}) : dispatchFile(database,owner,request,() => {}));
    await openPublished(page,mode);
    const ui = page.frameLocator('#napplet');
    if (mode === 'file-documents' && process.env.HYPERGOLIC_NOTEPAD_ARTIFACT) {
      const editor = ui.locator('#editor');
      const menu = async (action: string) => {
        await ui.locator('[data-menu="file"]').click();
        await ui.locator('[data-action="' + action + '"]').click();
      };
      await editor.fill('First draft');
      await menu('saveAs');
      await ui.locator('#fileNameInput').fill('Article.txt');
      await ui.locator('#fileAccept').click();
      await expect(ui.locator('#windowTitle')).toContainText('Article.txt');
      await editor.fill('Edited draft');
      await menu('save');
      await expect.poll(async () => (await database.document!(registration(),{type:'fs.read',path:'/Documents/Article.txt'})).result).toMatchObject({data:Buffer.from('Edited draft').toString('base64')});
      await page.reload();
      await menu('open');
      await ui.locator('#fileList').getByText('Article.txt').dblclick();
      await expect(editor).toHaveValue('Edited draft');
      return;
    }
    await expect(ui.locator('body')).toHaveText('Documents');
    const guest = await (await page.locator('#napplet').elementHandle())?.contentFrame();
    if (!guest) throw Error('Missing document frame');
    await guest.evaluate(() => (window as any).napplet.shell.ready());
    const result = await guest.evaluate(async () => {
      const api = (window as any).napplet;
      const path = '/Documents/Example.txt';
      const info = await api.fs.info();
      await api.fs.write(path,btoa('original'),{ifAbsent:true});
      const {revision} = await api.fs.stat(path);
      await api.fs.write(path,btoa('edited'),{ifRevision:revision});
      const stale = await api.fs.write(path,btoa('stale'),{ifRevision:revision}).catch((error:Error) => error.message);
      return {supported:api.shell.supports('fs'),roots:info.roots.map((root:any) => root.path),
        files:(await api.fs.list('/Documents')).map((entry:any) => entry.name),text:atob((await api.fs.read(path)).data),stale};
    });
    expect(result).toEqual({supported:true,roots:['/Documents'],files:['Example.txt'],text:'edited',stale:'conflict'});
    const changed = await guest.evaluate(async () => {
      const fs = (window as any).napplet.fs;
      const root = '/Documents/projects', changes: {watchId:string;path:string}[] = [];
      const listener = fs.onChanged((change:{watchId:string;path:string}) => changes.push(change));
      const watchId = await fs.watch('/Documents',{recursive:true});
      await fs.mkdir(root + '/one',{recursive:true});
      await fs.move(root + '/one',root + '/two');
      await fs.remove(root,true);
      const deadline = Date.now() + 5000;
      while (!changes.length && Date.now() < deadline) await new Promise(r => setTimeout(r,50));
      await fs.unwatch(watchId);
      listener.close();
      return changes.some(event => event.watchId === watchId && event.path.startsWith('/Documents'));
    });
    expect(changed).toBe(true);
  } finally { await database.close();disk.cleanup(); }
});
}

test('only a scoped signed version transits the SDK as inert bytes past the ordinary deadline',async({page})=>{
  await openPublished(page,'neighbor-resource');
  const guest=await publishedGuest(page);
  await page.clock.install();

  const source='<!doctype html><html><head></head><body>Private version</body></html>';
  const hash=digest(source);
  const address='neighborhood://'+'a'.repeat(64);
  const url='blossom:'+hash+'?xs='+encodeURIComponent(address);
  const handle='00000000-0000-4000-8000-000000000001';
  type Call={sequence:number, message:{type:string,id:string}};
  async function calls():Promise<Call[]> {
    return page.evaluate(()=>(window as any).__publishedTest.requests.filter((raw:any)=>raw.type==='capability')
      .map((raw:any)=>({sequence:raw.sequence,message:JSON.parse(raw.message)})));
  }
  async function next(type:string,after:number) {
    await expect.poll(async()=>(await calls()).some(call=>call.sequence>after && call.message.type===type)).toBe(true);
    return (await calls()).find(call=>call.sequence>after && call.message.type===type)!;
  }
  async function reply(call:Call, fields:object) {
    await page.evaluate(({call, fields})=>(window as any).__publishedTest.reply(call.sequence,
      {type:call.message.type+'.result',id:call.message.id,...fields}),{call,fields});
  }
  let previous=0;
  for(const kind of ['valid','tampered','revoked','native-revoked','public'] as const){
    await guest.evaluate(url=>{
      (window as any).outcome='pending';
      void (window as any).napplet.resource.bytes(url).then(async(blob:Blob)=>{
        (window as any).outcome={mime:blob.type,text:await blob.text()};
      },(e:Error)=>{(window as any).outcome=e.message;});
    },kind==='public'?'https://files.example.com/file':url);
    const read=await next('resource.bytes',previous);
    if(kind==='valid'){
      await page.clock.fastForward(32_000);
      expect(await guest.evaluate(()=>(window as any).outcome)).toBe('pending');
    }
    await reply(read,{transfer:{handle, length:source.length, mime:'application/octet-stream',updateHash:hash}});
    if(kind!=='public'){
      const chunk=await next('resource.__chunk',read.sequence);
      if(kind==='native-revoked')await page.evaluate(seq=>(window as any).__publishedTest.reply(seq,null),chunk.sequence);
      else if(kind==='revoked')await reply(chunk,{error:'revoked'});
      else await reply(chunk,{base64:Buffer.from(kind==='tampered'?source.replace('Private','Forged!'):source).toString('base64')});
      previous=chunk.sequence;
    }else previous=read.sequence;
    await expect.poll(()=>guest.evaluate(()=>(window as any).outcome)).toEqual(kind==='valid'?{mime:'application/octet-stream',text:source}:kind.endsWith('revoked')?'revoked':'decode-failed');
  }
  expect((await calls()).filter(call=>call.message.type==='resource.__chunk')).toHaveLength(4);
});

test('modern Outbox accepts the standard publish result and exposes no delivery extension',async({page})=>{
  await openPublished(page,'modern-services');
  await expect(page.frameLocator('#napplet').locator('body')).toHaveText('Services');
  const guest=(await (await page.locator('#napplet').elementHandle())?.contentFrame())!;
  const result = await guest.evaluate(async()=>{
    const guest = window as any;
    const event = {kind:1,created_at:1791158400,tags:[],content:'Unsupported publish options'};
    return {global:typeof guest.hypergolicOutboxDelivery, publish:await guest.napplet.outbox.publish(event,{deliveryId:'unsupported-id'})};
  });
  expect(result).toMatchObject({global:'undefined',publish:{ok:false}});
  await guest.evaluate(()=>{
    const guest = window as any;
    void guest.napplet.outbox.publish({kind:1,created_at:1791158400,tags:[],content:'Reviewed ordinary publication'},{toOutbox:true})
      .then((receipt:unknown)=>{guest.publishReceipt=receipt;});
  });
  const calls=()=>page.evaluate(()=>(window as any).__publishedTest.requests
    .filter((row:any)=>row.type==='capability')
    .map((row:any)=>({sequence:row.sequence,request:JSON.parse(row.message)}))
    .filter((row:any)=>row.request.type.startsWith('outbox.')));
  await expect.poll(async()=> (await calls()).length).toBe(1);
  const [publish] = await calls();
  expect(publish.request).toMatchObject({type:'outbox.publish',options:{toOutbox:true}});
  expect(publish.request.options).not.toHaveProperty('deliveryId');
  await page.evaluate(({sequence,request})=>{
    const reply=(window as any).__publishedTest.reply;
    reply(sequence,{type:'outbox.publish.result',id:request.id,ok:false,error:'publication result unknown',eventId:'a'.repeat(64)});
  },publish);
  await expect.poll(()=>guest.evaluate(()=>(window as any).publishReceipt)).toMatchObject({ok:false,error:'publication result unknown',eventId:'a'.repeat(64)});
  await guest.evaluate(()=>{
    parent.postMessage({type:'outbox.deliveryStatus',id:'obsolete-status',deliveryId:'unsupported-id'},'*');
    parent.postMessage({type:'outbox.cancelDelivery',id:'obsolete-cancellation',deliveryId:'unsupported-id'},'*');
  });
  await expect(page.getByRole('alert')).toHaveText('The napplet could not be loaded.');
  expect(await calls()).toHaveLength(1);
});
