import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {expect, test, type Page} from './published-wire';
import {claimGuestPort} from '../src/port-lifetime';
import {createGuestPort} from '../src/guest-port';

const sessionId = '12345678-1234-4234-9234-123456789abc';
const hash = (text: string) => createHash('sha256').update(text).digest('hex');
const url = '/assets/runtime/index.html?source=published&sessionId=' + sessionId;

async function launch(page: Page, script: string, modern = true, markup = '') {
  const html = '<!doctype html><html><head><script>' + script + '</script></head><body>Verified' + markup + '</body></html>';
  const htmlHash = hash(html);
  const length = Buffer.byteLength(html);
  const header = {
    type:'artifact.chunk', sessionId, sequence:0, ...(modern ? {manifestFormat:'nip-5d'} : {}),
    htmlHash, version:hash(htmlHash + ' /index.html\n'), publisher:'1'.repeat(64), eventId:'2'.repeat(64),
    domains:['storage'], appId:'isolation', byteLength:length, totalBytes:length, done:true,
  };
  await page.addInitScript(({header, html}) => {
    if (window !== top) return;
    const listeners = new Set<(event: {data:string}) => void>();
    const state = {messages:[] as string[], native:[] as string[], transfers:0, closed:0, violations:[] as string[]};
    Object.defineProperty(window, 'probe', {value: state});
    window.addEventListener('securitypolicyviolation', e => state.violations.push(e.effectiveDirective));
    window.addEventListener('message', event => {
      if (event.source !== document.querySelector('iframe#napplet')?.contentWindow) return;
      state.messages.push(event.data.type);
      for (const port of event.ports) {
        state.transfers++;
        const close = port.close.bind(port);
        port.close = () => {state.closed++; close();};
      }
    });
    Object.defineProperty(window, 'HypergolicHost', {value:{
      addEventListener: (_: string, fn: (event:{data:string})=>void) => listeners.add(fn),
      removeEventListener: (_: string, fn: (event:{data:string})=>void) => listeners.delete(fn),
      postMessage(raw: string) {
        const message = JSON.parse(raw);
        if (message.type === 'artifact.read') {
          for (const fn of listeners) fn({data:JSON.stringify(header) + '\n' + html});
        } else state.native.push(message.type);
      },
    }});
  }, {header,html});
  await page.goto(url);
}
const probe = (page: Page) => page.evaluate(() => (window as any).probe);

for (const modern of [true, false]) {
  const lane = modern ? 'private port' : 'path compatibility';
  test(lane + ' rejects both direct cookie reads and writes before readiness', async ({page}) => {
    await launch(page, `
      const results = [];
      for (const operation of [() => document.cookie, () => { document.cookie = 'test=1'; }]) {
        try { operation(); results.push('allowed'); }
        catch (error) { results.push(error.name); }
      }
      document.documentElement.dataset.cookies = results.join(',');
      window.napplet.shell.ready();
    `, modern);
    await expect(page.frameLocator('#napplet').locator('html')).toHaveAttribute('data-cookies', 'SecurityError,SecurityError');
    await expect.poll(async () => (await probe(page)).native).toContain('ready');
  });
  test(lane + ' first publisher script sees opaque srcdoc, leading policy and locked WebRTC descriptors', async ({page}) => {
    await page.addInitScript(() => {
      // Mirror the non-configurable document-start locks installed on Android and iOS.
      for (const name of ['RTCPeerConnection', 'webkitRTCPeerConnection', 'RTCDataChannel', 'RTCIceTransport']) {
        Object.defineProperty(globalThis, name, {value:undefined, writable:false, configurable:false});
      }
      Object.defineProperty(window, 'RTCFutureApi', {value:class{}, configurable:true});
      Object.defineProperty(window, 'otherRTC', {value:42});
    });
    await launch(page, `
      const names = Object.getOwnPropertyNames(window).filter(name => name.startsWith('RTC'));
      names.push('RTCFutureApi','webkitRTCPeerConnection','mozRTCPeerConnection','webkitRTCSessionDescription',
        'mozRTCSessionDescription','webkitRTCIceCandidate','mozRTCIceCandidate');
      const blocked = names.every(name => {
        const d = Object.getOwnPropertyDescriptor(window, name);
        return d && d.value === undefined && d.writable === false && !d.configurable;
      });
      const policy = document.head.firstElementChild;
      document.documentElement.dataset.first = JSON.stringify([location.href, self.origin, policy.httpEquiv,
        policy.content.split('; ').includes("connect-src 'none'"), blocked, window.otherRTC, !!window.napplet]);
      window.napplet.shell.ready();
    `, modern);
    await expect(page.frameLocator('#napplet').locator('html')).toHaveAttribute('data-first',
      JSON.stringify(['about:srcdoc','null','Content-Security-Policy',true,true,42,true]));
    await expect.poll(async () => (await probe(page)).native).toContain('ready');
    expect((await probe(page)).transfers).toBe(modern ? 1 : 0);
  });

  test(lane + ' denies child elements and speculative links before any attachment', async ({page}) => {
    await launch(page, 'window.napplet.shell.ready()', modern);
    const results = await page.frameLocator('#napplet').locator('body').evaluate(() => {
      const denied = (fn: () => unknown) => { try { fn(); return false; } catch { return true; } };
      const box = document.createElement('div');
      const html = '<iframe></iframe>';
      const checks = [
        denied(() => document.createElement('iFrame')),
        denied(() => document.createElementNS('http://www.w3.org/1999/xhtml', 'iframe')),
        denied(() => { box.innerHTML = html; }),
        denied(() => { box.innerHTML = '<template>' + html + '</template>'; }),
        denied(() => box.insertAdjacentHTML('afterbegin', html)),
        denied(() => document.createRange().createContextualFragment(html)),
        denied(() => new DOMParser().parseFromString(html, 'text/html')),
        denied(() => document.implementation.createHTMLDocument().createElement('iframe')),
      ];
      if ('setHTMLUnsafe' in box) checks.push(denied(() => box.setHTMLUnsafe(html)));
      for (const token of ['preconnect', 'prerender', 'dns-prefetch']) {
        const link = document.createElement('link');
        link.rel = 'icon';
        checks.push(
          denied(() => { link.rel = 'icon ' + token; }),
          denied(() => link.setAttribute('REL', token.toUpperCase())),
          denied(() => link.setAttributeNS(null, 'rel', token)),
          denied(() => { link.getAttributeNode('rel')!.value = token; }),
          denied(() => { link.getAttributeNode('rel')!.textContent = token; }),
          denied(() => link.relList.add(token)),
          denied(() => link.relList.replace('icon', token)),
          denied(() => { link.relList.value = token; }),
          denied(() => { box.innerHTML = '<link rel="' + token + '">'; }),
          link.rel === 'icon',
        );
      }
      box.classList.add('preconnect');
      box.innerHTML = '<link rel="icon"><strong>OK</strong>';
      return {denied: checks.every(Boolean), ordinary: box.textContent, children: window.length};
    });
    expect(results).toEqual({denied: true, ordinary: 'OK', children: 0});
    await expect.poll(async () => (await probe(page)).native).toEqual(['ready']);
  });

  for (const markup of ['<iframe></iframe>', '<link rel="icon PRE&#67;ONNECT">']) {
    test(lane + ' rejects unsafe verified markup before handoff ' + markup, async ({page}) => {
      await launch(page, 'window.napplet.shell.ready()', modern, markup);
      await expect(page.getByRole('alert')).toBeVisible();
      expect(await probe(page)).toMatchObject({native:['error'], transfers:0});
    });
  }

  for (const fault of ['nonconfigurable','silent failure','accessor']) {
    test(lane + ' stops parsing before handoff or publisher script on ' + fault, async ({page}) => {
      await page.addInitScript(fault => {
        if (window === top) return;
        const name = 'mozRTCIceCandidate';
        const define = Object.defineProperty;
        if (fault === 'nonconfigurable') define(window, name, {value:class{}, configurable:false});
        else Object.defineProperty = (target, key, options) => {
          if (target !== window || key !== name) return define(target, key, options);
          return fault === 'accessor' ? define(target, key, {get:() => undefined}) : target;
        };
      }, fault);
      const markers: string[] = [];
      page.on('console', row => {if (row.text() === 'publisher-ran') markers.push(row.text());});
      await launch(page, 'console.log("publisher-ran");', modern);
      await expect(page.getByRole('alert')).toBeVisible();
      expect(await probe(page)).toMatchObject({native:['error'], messages:['hypergolic.bootstrap-failed'], transfers:0});
      expect(markers).toEqual([]);
    });
  }
}

test('permissive first parent frame directive refuses even the isolation probe', async ({page}) => {
  const document = readFileSync('dist/index.html','utf8').replace("frame-src 'none'", "frame-src 'self'; frame-src 'none'");
  await page.route('**/assets/runtime/index.html?*', route => route.fulfill({contentType:'text/html', body:document}));
  const frames: string[] = [];
  page.on('frameattached', frame => frames.push(frame.url()));
  await launch(page, '');
  await expect(page.getByRole('alert')).toBeVisible();
  expect(frames).toEqual([]);
});

for (const when of ['before', 'after']) {
  test('embedding policy blocks same-host frame navigation ' + when + ' first load', async ({page}) => {
    const requests: string[] = [];
    await page.route('**/forbidden', route => {requests.push(route.request().url()); return route.abort();});
    const navigate = "location.href='http://127.0.0.1:4187/forbidden'";
    await launch(page, when === 'before' ? navigate : 'window.napplet.shell.ready()');
    if (when === 'after') {
      const body = page.frameLocator('#napplet').locator('body');
      await expect(body).toHaveText('Verified');
      await body.evaluate(() => {location.href='http://127.0.0.1:4187/forbidden';});
    }
    await expect.poll(async () => (await probe(page)).violations).toContain('frame-src');
    expect(requests).toEqual([]);
  });
}

for (const [type, count] of [['napplet.hello',0],['napplet.hello',2],['shell.ready',1]] as const) {
  test('bootstrap fault retires the frame and closes transfers for ' + type + ' with ' + count + ' ports', async ({page}) => {
    await page.addInitScript(({type,count}) => {
      if (window === top || location.href !== 'about:srcdoc') return;
      // The host-only controller probe never creates a guest channel.
      const Channel = MessageChannel;
      window.MessageChannel = class extends Channel {
        constructor() {
          super();
          parent.postMessage({type}, '*', Array.from({length:count}, () => new Channel().port2));
        }
      };
    }, {type,count});
    await launch(page, 'window.napplet.shell.ready()');
    await expect(page.getByRole('alert')).toBeVisible();
    expect(await probe(page)).toMatchObject({native:['error'], transfers:count, closed:count});
  });
}

test('second hello closes both bound and fresh ports', async ({page}) => {
  await launch(page, 'window.napplet.shell.ready()');
  await expect.poll(async () => (await probe(page)).native).toEqual(['ready']);
  await page.frameLocator('#napplet').locator('body').evaluate(() => {
    parent.postMessage({type:'napplet.hello'}, '*', [new MessageChannel().port2]);
  });
  await expect(page.getByRole('alert')).toBeVisible();
  expect(await probe(page)).toMatchObject({native:['ready','error'], transfers:2, closed:2});
});

test('child context retires the bound guest before dispatching the exposing port message', async ({page}) => {
  // Simulate a native frame appearing independently of the guest's guarded APIs.
  await page.addInitScript(() => {
    if (window !== top) (window as any).testChild = document.createElement('iframe');
  });
  await launch(page, 'window.napplet.shell.ready()');
  await expect.poll(async () => (await probe(page)).native).toEqual(['ready']);
  await page.frameLocator('#napplet').locator('body').evaluate(() => {
    document.body.append((window as any).testChild);
    void (window as any).napplet.storage.setItem('child','rejected');
  });
  await expect(page.getByRole('alert')).toBeVisible();
  expect(await probe(page)).toMatchObject({native:['ready','error'], transfers:1, closed:1});
});

test('presenting a port twice or mixing it with fresh transfers preserves its original owner', () => {
  const closed: string[] = [];
  const port = (name: string) => ({close() {closed.push(name);}} as MessagePort);
  const owner = port('owner');
  expect(claimGuestPort(owner)).toBe(true);
  const source = {} as Window;
  const frame = {isConnected:true, contentWindow:source} as HTMLIFrameElement;
  const unexpected = () => {throw new Error('Second owner was admitted');};
  const bridge = {bindPort:unexpected} as unknown as Parameters<typeof createGuestPort>[2];
  for (const ports of [[owner],[port('new'),owner]]) {
    let retired = false;
    const guest = createGuestPort(frame, source, bridge, [], unexpected, unexpected,
      {enforcePrivateChannel:true} as Parameters<typeof createGuestPort>[6], unexpected,
      () => {retired = true; guest.close();});
    guest.receive({source, origin:'null', isTrusted:true, data:{type:'napplet.hello'}, ports} as unknown as MessageEvent);
    expect(retired).toBe(true);
  }
  expect(closed).toEqual(['new']);
});
