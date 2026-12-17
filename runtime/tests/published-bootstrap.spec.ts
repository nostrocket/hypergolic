import { expect, test, type Page } from '@playwright/test';
import { createHash } from 'node:crypto';
import { finalizeEvent } from 'nostr-tools/pure';

type Surface = {
  globals: string[];
  browserObjects: Record<string, string[]>;
  domains: Record<string, Record<string, string>>;
  supports: Record<string, boolean>;
  portPaths: string[];
};

const generation = '12345678-1234-4234-9234-123456789abc';
const declared = ['catalog', 'common', 'config', 'count', 'cvm', 'fs', 'gamepad', 'identity', 'inc', 'intent',
  'keys', 'link', 'lists', 'media', 'neighbor', 'notify', 'outbox', 'relay', 'resource', 'storage', 'system', 'theme', 'upload'];

// Expected members come from the NAP revisions pinned in tools/conformance/specs.json.
const pinnedMembers = {
  count: { query: 'function' },
  notify: { badge: 'function', dismiss: 'function', onAction: 'function', onClicked: 'function',
    onControls: 'function', onDismissed: 'function', registerChannel: 'function', requestPermission: 'function', send: 'function' },
  upload: { info: 'function', onStatus: 'function', status: 'function', upload: 'function' },
  outbox: { getEvent: 'function', publish: 'function', query: 'function', resolveRelays: 'function', subscribe: 'function' },
  shell: { onReady: 'function', ready: 'function', services: 'object', supports: 'function' },
  storage: { getItem: 'function', instance: 'object', keys: 'function', removeItem: 'function', setItem: 'function' },
  theme: { get: 'function', onChanged: 'function' },
};

// This is the first publisher script in both the real guest and the browser reference.
function capturePublisherBootstrap(expected: string[]) {
  type Napplet = Record<string, Record<string, unknown>> & {
    shell: { supports(domain: string): boolean; ready(): Promise<{capabilities: {domains: string[]}}> };
    outbox?: { query(filter: object): Promise<{events: unknown[]}> };
  };
  const root = document.documentElement;
  const keyNames = (value: object) => Reflect.ownKeys(value).map(String).sort();
  function apiKeys(value: object): PropertyKey[] {
    const keys = new Set<PropertyKey>();
    for (let layer: object | null = value; layer && layer !== Object.prototype; layer = Object.getPrototypeOf(layer)) {
      for (const key of Reflect.ownKeys(layer)) keys.add(key);
    }
    return [...keys];
  }
  function capture(): Surface {
    const napplet = (window as Window & {napplet?: Napplet}).napplet;
    const globals = keyNames(window);
    const browserObjects = Object.fromEntries(Object.entries({windowPrototype:Window.prototype,
      navigator, navigatorPrototype:Navigator.prototype, document, objectPrototype:Object.prototype})
      .map(([name, value]) => [name, keyNames(value)]));
    const portPaths: string[] = [];
    const seen = new WeakSet<object>();
    function inspect(value: unknown, path: string) {
      if (value instanceof MessagePort) { portPaths.push(path); return; }
      if (!value || (typeof value !== 'object' && typeof value !== 'function') || seen.has(value)) return;
      seen.add(value);
      for (const key of Reflect.ownKeys(value)) {
        // Data descriptors include non-enumerable and symbolic members without invoking arbitrary getters.
        const descriptor = Object.getOwnPropertyDescriptor(value, key);
        if (descriptor && 'value' in descriptor) inspect(descriptor.value, path + '.' + String(key));
      }
    }
    for (const key of Reflect.ownKeys(window)) {
      if (Object.getOwnPropertyDescriptor(window, key)?.value instanceof MessagePort) portPaths.push('window.' + String(key));
    }
    inspect(napplet, 'window.napplet');
    const domains = napplet ? Object.fromEntries(apiKeys(napplet).map(key => {
      const value: object = Reflect.get(napplet, key);
      const path = 'window.napplet.' + String(key);
      inspect(value, path);
      const members = apiKeys(value).map(member => {
        const operation: unknown = Reflect.get(value, member);
        inspect(operation, path + '.' + String(member));
        return [String(member), typeof operation];
      });
      return [String(key), Object.fromEntries(members)];
    })) : {};
    const supports = napplet ? Object.fromEntries([...expected, 'shell', 'not-a-nap-domain'].map(domain =>
      [domain, napplet.shell.supports(domain)])) : {};
    return {globals, browserObjects, domains, supports, portPaths};
  }
  root.dataset.bootstrapSurface = JSON.stringify(capture());
  const napplet = (window as Window & {napplet?: Napplet}).napplet;
  if (!napplet) return;
  void napplet.shell.ready().then(environment => {
    root.dataset.bootstrapEnvironment = JSON.stringify([...environment.capabilities.domains].sort());
    root.dataset.bootstrapReadySurface = JSON.stringify(capture());
  });
  // The first ordinary read uses the already-installed API, independent of Shell readiness.
  if (napplet.outbox) void napplet.outbox.query({kinds:[1],limit:1}).then(result => {
    root.dataset.outboxResult = String(result.events.length);
  });
}

const html = `<!doctype html><html lang="en"><head><title>Published bootstrap</title><script>(${capturePublisherBootstrap.toString()})(${JSON.stringify(declared)});</script></head><body>Published bootstrap</body></html>`;
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const htmlHash = hash(html);
const manifest = finalizeEvent({kind:35129, created_at:1, content:'Published bootstrap fixture',
  tags:[['d','bootstrap-fixture'], ['x',htmlHash], ...declared.map(domain => ['O',domain])]}, new Uint8Array(32).fill(1));

async function published(page: Page, grants: string[]) {
  await page.addInitScript(({generation, html, htmlHash, manifest, version, grants}) => {
    if (window !== window.top) return;
    const peer = new Set<(event: {data: string}) => void>();
    const state = { diagnostics: [] as string[], queries: [] as unknown[], hello: [] as number[] };
    Object.defineProperty(window, '__bootstrapHostTest', {value:state});
    window.addEventListener('message', event => {
      if (event.source === document.querySelector<HTMLIFrameElement>('iframe#napplet')?.contentWindow && event.data?.type === 'napplet.hello') {
        state.hello.push(event.ports.length);
      }
    });
    const reply = (data: string) => { for (const listener of peer) listener({data}); };
    Object.defineProperty(window, 'HypergolicHost', {value:{
      addEventListener: (_type: string, listener: (event: {data: string}) => void) => peer.add(listener),
      removeEventListener: (_type: string, listener: (event: {data: string}) => void) => peer.delete(listener),
      postMessage(raw: string) {
        const message = JSON.parse(raw);
        if (message.type === 'ready' || message.type === 'error') state.diagnostics.push(message.type);
        if (message.type === 'artifact.read' && message.sequence === 0) {
          const bytes = new TextEncoder().encode(html).length;
          reply(JSON.stringify({type:'artifact.chunk', sessionId:generation, sequence:0, manifestFormat:'nip-5d',
            publisher:manifest.pubkey, eventId:manifest.id, appId:'bootstrap-fixture', htmlHash, version,
            domains:grants, byteLength:bytes, totalBytes:bytes, done:true}) + '\n' + html);
        }
        if (message.type !== 'capability') return;
        const call = JSON.parse(message.message);
        if (call.type !== 'outbox.query') return;
        state.queries.push(call.filters);
        reply(JSON.stringify({type:'capability.result', sessionId:generation, sequence:message.sequence,
          response:JSON.stringify({type:'outbox.query.result',id:call.id,events:[]})}));
      },
    }});
  }, {generation, html, htmlHash, manifest, version:hash(`${htmlHash} /index.html\n`), grants});
  await page.goto(`/assets/runtime/index.html?source=published&sessionId=${generation}`);
}

async function surface(page: Page, selector: string, attribute = 'data-bootstrap-surface'): Promise<Surface> {
  const root = page.frameLocator(selector).locator('html');
  await expect(root).toHaveAttribute(attribute, /\S/);
  return JSON.parse((await root.getAttribute(attribute))!);
}

for (const [label, grants] of [['no grants', []], ['Outbox only', ['outbox']], ['multiple grants', declared]] as const) {
  test(`published NIP-5D bootstrap exposes only approved APIs with ${label}`, async ({context, page}) => {
    const reference = await context.newPage();
    await reference.route('**/tests/bootstrap-reference', route => route.fulfill({contentType:'text/html',
      body:'<!doctype html><iframe sandbox="allow-scripts" title="Reference publisher document"></iframe>'}));
    await reference.goto('/tests/bootstrap-reference');
    await reference.locator('iframe').evaluate((frame: HTMLIFrameElement, document) => { frame.srcdoc = document; }, html);
    const baseline = await surface(reference, 'iframe');
    await reference.close();
    expect(baseline.domains).toEqual({});
    expect(baseline.globals).not.toContain('napplet');

    await published(page, [...grants]);
    const guest = await surface(page, '#napplet');
    expect(await page.locator('#napplet').getAttribute('sandbox')).toBe('allow-scripts');
    const aliases = ['webkit', 'moz'].flatMap(prefix =>
      ['RTCPeerConnection', 'RTCSessionDescription', 'RTCIceCandidate'].map(name => prefix + name));
    expect(guest.globals.filter(key => !baseline.globals.includes(key))).toEqual(
      ['napplet', ...aliases.filter(key => !baseline.globals.includes(key))].sort());
    expect(guest.browserObjects).toEqual(baseline.browserObjects);
    expect(guest.portPaths).toEqual([]);
    const exposed = ['shell', ...grants].sort();
    expect(Object.keys(guest.domains).sort()).toEqual(exposed);
    expect(guest.supports).toEqual(Object.fromEntries([...declared, 'shell', 'not-a-nap-domain'].map(domain =>
      [domain, exposed.includes(domain)])));
    for (const [domain, members] of Object.entries(pinnedMembers)) {
      expect(guest.domains[domain], domain).toEqual(exposed.includes(domain) ? members : undefined);
    }
    const root = page.frameLocator('#napplet').locator('html');
    await expect(root).toHaveAttribute('data-bootstrap-environment', JSON.stringify(exposed));
    expect(await surface(page, '#napplet', 'data-bootstrap-ready-surface')).toEqual(guest);
    if (exposed.includes('outbox')) await expect(root).toHaveAttribute('data-outbox-result', '0');
    const host = await page.evaluate(() => {
      const topDocument = window as Window & {__bootstrapHostTest?: object};
      return {nativeBridge: Object.hasOwn(topDocument, 'HypergolicHost'),
        controls: ['__hypergolicMediaActive', '__hypergolicGuestOutput', '__hypergolicInputActive'].every(name => Object.hasOwn(topDocument, name)),
        guestApiInHost: Object.hasOwn(topDocument, 'napplet'), state:topDocument.__bootstrapHostTest};
    });
    expect(host).toEqual({nativeBridge:true, controls:true, guestApiInHost:false,
      state:{diagnostics:['ready'], hello:[1], queries:exposed.includes('outbox') ? [[{kinds:[1],limit:1}]] : []}});
  });
}

// Observe the host side of the real port. An absent JS binding alone cannot prove
// that the shell withheld a push from a guest that declared but did not receive Theme.
for (const granted of [false, true]) {
  test(`published Theme delivery with domain ${granted ? 'granted' : 'withheld'}`, async ({page}) => {
    await page.emulateMedia({colorScheme: 'dark'});
    await page.addInitScript(() => {
      if (window !== window.top) return;
      const send = MessagePort.prototype.postMessage;
      MessagePort.prototype.postMessage = function (this: MessagePort, ...args: Parameters<typeof send>) {
        if (args[0]?.type === 'theme.changed') {
          const root = document.documentElement;
          root.dataset.themePushes = String(Number(root.dataset.themePushes ?? 0) + 1);
        }
        return Reflect.apply(send, this, args);
      };
    });
    await published(page, granted ? ['theme'] : []);
    const root = page.frameLocator('#napplet').locator('html');
    await expect(root).toHaveAttribute('data-bootstrap-environment', JSON.stringify(granted ? ['shell', 'theme'] : ['shell']));
    if (granted) await root.evaluate(element => {
      type Listener = (value: {colors: {background: string}}) => void;
      const {theme} = (window as Window & {napplet: {theme: {onChanged(cb: Listener): {close(): void}}}}).napplet;
      const first = theme.onChanged(() => element.setAttribute('data-closed-listener', 'called'));
      theme.onChanged(value => element.setAttribute('data-background', value.colors.background));
      first.close();
      first.close();
    });
    for (const [scheme, color] of [['light', '#F5F2E9'], ['dark', '#211E1D']] as const) {
      await page.emulateMedia({colorScheme: scheme});
      await expect(page.locator('html')).toHaveCSS('color-scheme', scheme);
      if (granted) await expect(root).toHaveAttribute('data-background', color);
    }
    expect(await root.getAttribute('data-closed-listener')).toBeNull();
    expect(await page.locator('html').getAttribute('data-theme-pushes')).toBe(granted ? '2' : null);
  });
}
