import assert from 'node:assert/strict';
import {createHash, randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {withHost} from './host.mjs';
import trace from './gamepad/trace.json' with {type:'json'};

const fixture = '<!doctype html><html><head></head><body>Controller probe</body></html>';
const testerHash = '0ec2343952dda790f7051eea8acb6b6f4963200d32446516a91a0b227c97139e';
const digest = text => createHash('sha256').update(text).digest('hex');

// The production host verifies and mounts this document through its native artifact reader.
// Only the native file delivery and the trusted top document's hardware reader are simulated.
async function mountDocument(page, url, domains, html, native) {
  const sessionId = randomUUID(), htmlHash = digest(html), size = Buffer.byteLength(html);
  assert.ok(size <= 256 * 1024);
  const header = {type:'artifact.chunk', sequence:0, sessionId, byteLength:size, totalBytes:size, done:true,
    publisher:'1'.repeat(64), eventId:'2'.repeat(64), appId:'controller-test', manifestFormat:'nip-5d',
    version:digest(htmlHash + ' /index.html\n'), htmlHash, domains};
  await page.addInitScript(({header, html, native}) => {
    if (window !== top) {
      const raw = navigator.getGamepads;
      window.nativeReaderStatus = () => {
        if (!raw) return 'unavailable';
        try { raw.call(navigator); return 'accessible'; }
        catch (error) { return error.name; }
      };
      const send = MessagePort.prototype.postMessage;
      MessagePort.prototype.postMessage = function (data, ...args) {
        if (data?.type === 'shell.ready' || data?.type?.endsWith('gamepad.subscribe')) window.guestPort = this;
        return send.call(this, data, ...args);
      };
      return;
    }
    const listeners = new Set();
    if (native) Object.defineProperty(window, '__hypergolicNativeGamepad', {value:true});
    const state = window.controllerProbe = {pads:[null, null], replies:[], blocked:false, unavailable:false,
      native, observations:[], reads:0};
    state.nativeChange = () => {
      if (!native) return;
      const reason = state.blocked ? 'blocked' : state.unavailable ? 'unavailable' : null;
      window.__hypergolicGamepadState(reason ? {available:false, reason, pads:[]} : {available:true, pads:structuredClone(state.pads)});
    };
    window.HypergolicHost = {
      addEventListener: (_, f) => listeners.add(f), removeEventListener: (_, f) => listeners.delete(f),
      postMessage(raw) {
        const request = JSON.parse(raw);
        if (request.type === 'error') state.diagnostic = request.code;
        if (request.type === 'gamepad.observe') {
          if (request.sessionId !== header.sessionId) throw Error('Wrong observer generation');
          state.observations.push(request.active);
          if (request.active) queueMicrotask(state.nativeChange);
          return;
        }
        if (request.type !== 'artifact.read' || request.sessionId !== header.sessionId) return;
        for (const notify of listeners) notify({data:JSON.stringify(header) + '\n' + html});
      },
    };
    state.reader = () => {
      state.reads++;
      if (state.blocked) throw new DOMException('Denied by fixture policy', 'SecurityError');
      return state.pads;
    };
    Object.defineProperty(navigator, 'getGamepads', {configurable:true, value:state.reader});
    window.addEventListener('message', event => {
      if (event.source !== document.querySelector('#napplet')?.contentWindow ||
          event.data?.type !== 'napplet.hello' || event.ports.length !== 1) return;
      const port = event.ports[0];
      const send = port.postMessage.bind(port);
      port.postMessage = value => {
        if (value?.type === 'gamepad.state') state.replies.push(value);
        send(value);
      };
    });
  }, {header, html, native});
  const address = new URL(url);
  address.search = new URLSearchParams({sessionId, source:'published'});
  await page.goto(address.href);
  await page.bringToFront();
}

async function openGuest(page, url, domains, html = fixture, native = false) {
  await mountDocument(page, url, domains, html, native);
  const guest = page.frameLocator('#napplet').locator('body');
  await guest.evaluate(() => window.napplet.shell.ready(), undefined, {timeout:5000});
  return guest;
}

async function frames(page) {
  await page.evaluate(() => new Promise(resolve => {
    requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  }));
}

async function apply(page, guest, action) {
  if (action === 'malformed') {
    await guest.evaluate(() => window.guestPort.postMessage({type:'gamepad.subscribe', id:'unexpected'}));
  } else if (action === 'subscribe' || action === 'unsubscribe') {
    await guest.evaluate((_, action) => window.guestPort.postMessage({type:'gamepad.' + action}), action);
  } else {
    await page.evaluate(action => {
      const source = window.controllerProbe;
      switch (action) {
        case 'connect':
          Object.defineProperty(navigator, 'getGamepads', {configurable:true, value:source.reader});
          source.blocked = false;
          source.unavailable = false;
          source.pads[1] = {index:1, id:'Test controller', mapping:'standard', connected:true,
            timestamp:42, axes:[-1, 1], buttons:[{value:1, pressed:true, touched:true}, {value:0.25, pressed:false, touched:true}]};
          window.dispatchEvent(new Event('gamepadconnected'));
          break;
        case 'release':
          Object.assign(source.pads[1], {timestamp:43, axes:[0, 0], buttons:Array.from({length:2}, () => ({value:0, pressed:false, touched:false}))});
          break;
        case 'disconnect':
          source.pads[1] = null;
          window.dispatchEvent(new Event('gamepaddisconnected'));
          break;
        case 'focus': window.__hypergolicInputActive(true, false, true); break;
        case 'blur': window.__hypergolicInputActive(false, false, false); break;
        case 'hide': window.__hypergolicMediaActive(false); break;
        case 'show': window.__hypergolicMediaActive(true); break;
        case 'unavailable':
          source.blocked = false;
          source.unavailable = true;
          Object.defineProperty(navigator, 'getGamepads', {configurable:true, value:undefined});
          window.dispatchEvent(new Event('focus'));
          break;
        case 'block': source.blocked = true; break;
        case 'endSession': window.dispatchEvent(new Event('pagehide')); break;
        default: throw Error('Unknown controller trace action ' + action);
      }
      if (['connect', 'release', 'disconnect', 'block', 'unavailable'].includes(action)) source.nativeChange();
    }, action);
  }
  await frames(page);
}

export function observeGamepadTrace(engine, native = false) {
  return withHost(engine, async (page, url) => {
    const guest = await openGuest(page, url, ['gamepad'], fixture, native);
    assert.equal(await guest.evaluate(() => window.napplet.shell.supports('gamepad')), true);
    await page.waitForFunction(() => window.controllerProbe.replies.length > 0);
    const initial = await page.evaluate(() => window.controllerProbe.replies[0]);
    assert.deepEqual(initial.pads, [null, null]);
    assert.equal(initial.available, true);
    await apply(page, guest, 'unsubscribe');
    await page.evaluate(() => { window.controllerProbe.replies.length = 0; });
    await guest.evaluate(() => {
      window.padCallbacks = [];
      const sameHandler = state => window.padCallbacks.push(state);
      window.napplet.gamepad.onChange(sameHandler);
      window.napplet.gamepad.onChange(sameHandler).close();
      window.closedCallbacks = 0;
      const disposable = window.napplet.gamepad.onChange(() => window.closedCallbacks++);
      disposable.close();
    });
    for (const {action, output} of trace) {
      if (action === 'endSession') assert.equal(await guest.evaluate(() => window.closedCallbacks), 0);
      await apply(page, guest, action);
      const actual = await page.evaluate(() => window.controllerProbe.replies.splice(0));
      assert.deepEqual(actual, output ? [output] : [], 'Lean wire trace after ' + action);
      if (output) {
        const state = await guest.evaluate(() => window.padCallbacks.at(-1));
        assert.deepEqual({type:'gamepad.state', ...state}, output);
        assert.deepEqual(await guest.evaluate(() => {
          const api = window.napplet.gamepad;
          return [api.available, api.focused, api.getGamepads()];
        }), [state.available, state.focused, state.pads]);
      }
    }
    if (native) {
      const observation = await page.evaluate(() => {
        const {observations, reads} = window.controllerProbe;
        return {observations, reads};
      });
      assert.deepEqual(observation, {observations:[true, false, true, false, true, false], reads:0});
    }
    return true;
  });
}

export async function observeGamepadIsolation(engine) {
  for (const entry of ['poll', 'listener', 'property']) await observeBrowserProjection(engine, entry);
  return true;
}

function observeBrowserProjection(engine, entry) {
  return withHost(engine, async (page, url) => {
    const guest = await openGuest(page, url, [], fixture, true);
    assert.equal(await guest.evaluate(() => window.napplet.shell.supports('gamepad') || !!window.napplet.gamepad), false);
    assert.match(await page.locator('#napplet').getAttribute('allow'), /gamepad 'none'/);
    const original = await guest.evaluate(() => window.nativeReaderStatus());
    assert.ok(original === 'SecurityError' || original === 'unavailable', 'Underlying native reader: ' + original);
    await apply(page, guest, 'subscribe');
    assert.deepEqual(await page.evaluate(() => window.controllerProbe.observations), [], 'No ambient native observation');
    await guest.evaluate((_, entry) => {
      const connected = event => { window.connectedPad = event.gamepad.index; };
      if (entry === 'poll') navigator.getGamepads();
      else if (entry === 'listener') window.addEventListener('gamepadconnected', connected);
      else window.ongamepadconnected = connected;
    }, entry);
    await frames(page);
    assert.deepEqual(await page.evaluate(() => window.controllerProbe.observations), [true], entry + ' starts observation');
    await apply(page, guest, 'focus');
    await apply(page, guest, 'connect');
    const read = () => guest.evaluate(() => {
      const pad = navigator.getGamepads()[1];
      return pad && [pad.index, pad.timestamp, [...pad.axes], pad.buttons[0].value];
    });
    assert.deepEqual(await read(), [1, 42, [-1,1], 1]);
    if (entry !== 'poll') assert.equal(await guest.evaluate(() => window.connectedPad), 1);
    await apply(page, guest, 'blur');
    assert.deepEqual(await read(), [1, 0, [0,0], 0]);
    assert.equal(await page.evaluate(() => window.controllerProbe.replies.length), 0, 'undeclared public wire');
    return true;
  });
}

// Opt-in replay of the byte-exact published Controller Tester. The public app supplies its own pass indicators.
export async function observeControllerTester(engine, path, native = false) {
  const bytes = await readFile(path);
  assert.equal(digest(bytes), testerHash);
  return withHost(engine, async (page, url) => {
    const guest = await openGuest(page, url, ['gamepad'], bytes.toString('utf8'), native);
    await apply(page, guest, 'focus');
    await apply(page, guest, 'connect');
    const status = guest.locator('#status'), button = guest.locator('[data-button="0"]');
    assert.equal(await status.textContent(), 'Live · focused');
    assert.equal(await button.getAttribute('data-pressed'), 'true');
    await apply(page, guest, 'blur');
    assert.equal(await status.textContent(), 'Idle · unfocused');
    assert.equal(await button.getAttribute('data-pressed'), 'false');
    assert.equal(await guest.locator('#hint').getAttribute('data-error'), 'false');
    const checks = await guest.locator('#checks').textContent();
    assert.equal(checks, '✓ Received state · ✓ Live input · ✓ Neutral on blur');
    // The native key window owns controller focus independently of a DOM text responder.
    await page.evaluate(() => Object.defineProperty(document, 'hasFocus', {value:() => false}));
    await apply(page, guest, 'focus');
    assert.equal(await status.textContent(), native ? 'Live · focused' : 'Idle · unfocused');
    assert.equal(await button.getAttribute('data-pressed'), native ? 'true' : 'false');
    await apply(page, guest, 'disconnect');
    assert.equal(await guest.locator('.pad').count(), 0);
    return checks;
  });
}

// Each retained native surface has its own trusted top document and sandboxed guest.
// Both receive the same OS reading, even when only one owns native input focus.
export function observeGamepadPair(engine) {
  return withHost(engine, async (first, firstUrl) => {
    const firstGuest = await openGuest(first, firstUrl, ['gamepad'], fixture, true);
    return withHost(engine, async (second, secondUrl) => {
      const secondGuest = await openGuest(second, secondUrl, ['gamepad'], fixture, true);
      const surfaces = [[first, firstGuest], [second, secondGuest]];
      const readings = async () => Promise.all(surfaces.map(([,guest]) => guest.evaluate(() => {
        const api = window.napplet.gamepad;
        return [api.focused, api.getGamepads().map(pad => pad && [pad.timestamp, pad.buttons[0].value])];
      })));
      const both = action => Promise.all(surfaces.map(([page, guest]) => apply(page, guest, action)));
      const live = [true,[null,[42,1]]], idle = [false,[null,[0,0]]];
      await apply(first, firstGuest, 'focus');
      await both('connect');
      assert.deepEqual(await readings(), [live, idle]);
      // Closing native Settings returns controller focus before WK restores a DOM responder.
      await apply(first, firstGuest, 'blur');
      await first.evaluate(() => Object.defineProperty(document, 'hasFocus', {value:() => false}));
      await apply(first, firstGuest, 'focus');
      assert.deepEqual(await readings(), [live, idle], 'regained native controller focus with no DOM keyboard focus');
      await apply(first, firstGuest, 'blur');
      await apply(second, secondGuest, 'focus');
      assert.deepEqual(await readings(), [idle, live]);
      await both('disconnect');
      assert.deepEqual(await readings(), [[false,[null,null]], [true,[null,null]]]);
      await both('connect');
      assert.deepEqual(await readings(), [idle, live]);
      return true;
    });
  });
}

// WebView 102 reports document-start script and message-listener support, but ships
// the Gamepad policy check disabled. Publisher bytes must never execute on that path.
export function observeGamepadAdmission(engine) {
  return withHost(engine, async (page, url) => {
    const publisher = '<!doctype html><html><head><script>throw new Error("controller publisher executed")</script></head><body>Admission fixture</body></html>';
    let executed = false;
    page.on('pageerror', error => { if (error.message === 'controller publisher executed') executed = true; });
    await page.addInitScript(() => {
      if (window !== top) Object.defineProperty(Navigator.prototype, 'getGamepads', {
        configurable:true, value() { return []; },
      });
    });
    await mountDocument(page, url, [], publisher, true);
    const alert = page.getByRole('alert');
    await alert.waitFor({timeout:5000});
    assert.match(await alert.textContent(), /isolate controller input/i);
    assert.equal(await page.evaluate(() => window.controllerProbe.diagnostic), 'gamepad-isolation');
    assert.equal(await page.locator('#napplet').count(), 0);
    assert.equal(executed, false);
    return true;
  });
}
