import type {GuestBindingTransport} from './guest-port';
import type {PadState} from './gamepad-session';
import type {Pad} from './gamepad-reader';

/** Serialized alongside the NAP binding for games that poll or listen through the browser API. */
export function projectBrowserGamepad(read: () => PadState, subscribe: () => void, lazy: boolean) {
  let projection: (Gamepad | null)[] = [];
  function shim() {
    const descriptor = Object.getOwnPropertyDescriptor(Navigator.prototype, 'getGamepads');
    if (!descriptor || typeof descriptor.value !== 'function') return false;
    try { descriptor.value.call(navigator); return false; }
    catch (error) { if (!(error instanceof DOMException) || error.name !== 'SecurityError') return false; }
    Object.defineProperty(Navigator.prototype, 'getGamepads', {...descriptor, value:function getGamepads(this: Navigator) {
      if (this !== navigator) throw new TypeError('Illegal invocation');
      subscribe();
      if (read().reason === 'blocked') throw new DOMException('Controller access denied.', 'SecurityError');
      return projection.slice();
    }});
    return true;
  }
  if (!shim()) return undefined;
  function project(pad: Pad): Gamepad {
    const buttons = pad.buttons.map(button => Object.freeze(Object.setPrototypeOf({...button}, globalThis.GamepadButton?.prototype ?? Object.prototype)));
    return Object.freeze(Object.setPrototypeOf({...pad, buttons:Object.freeze(buttons), axes:Object.freeze([...pad.axes]),
      vibrationActuator:null, hapticActuators:Object.freeze([])}, globalThis.Gamepad?.prototype ?? Object.prototype));
  }
  function dispatch(type: string, pad: Gamepad) {
    const event = new Event(type);
    if (globalThis.GamepadEvent) Object.setPrototypeOf(event, GamepadEvent.prototype);
    Object.defineProperty(event, 'gamepad', {value:pad, enumerable:true});
    window.dispatchEvent(event);
  }
  if (lazy) {
    // Games may wait for a connection event before their first poll.
    const original = EventTarget.prototype.addEventListener;
    EventTarget.prototype.addEventListener = function addEventListener(type, listener, options) {
      original.call(this, type, listener, options);
      if (this === window && listener && (type === 'gamepadconnected' || type === 'gamepaddisconnected')) subscribe();
    };
    for (const name of ['ongamepadconnected', 'ongamepaddisconnected']) {
      const descriptor = Object.getOwnPropertyDescriptor(window, name);
      if (descriptor?.configurable && descriptor.set) Object.defineProperty(window, name, {...descriptor,
        set(handler) {
          descriptor.set!.call(this, handler);
          if (typeof handler === 'function') subscribe();
        },
      });
    }
  }
  return (state: PadState) => {
      const previous = projection;
      projection = state.pads.map(pad => pad ? project(pad) : null);
      for (let i = 0; i < Math.max(previous.length, projection.length); i++) {
        const before = previous[i], after = projection[i];
        if (before && before.id !== after?.id) {
          dispatch('gamepaddisconnected', Object.freeze(Object.setPrototypeOf({...before, connected:false}, Object.getPrototypeOf(before))));
        }
        if (after && after.id !== before?.id) dispatch('gamepadconnected', after);
      }
  };
}

/** Serialized into the opaque guest. Only the trusted parent reads hardware. */
export function installGamepad(wire: GuestBindingTransport | undefined, granted: boolean, projectBrowser: typeof projectBrowserGamepad) {
  const guest = window as Window & {napplet?: {shell?: {ready(): Promise<unknown>}; gamepad?: object}};
  const owner = window.parent;
  const prefix = granted ? 'gamepad.' : 'hypergolic.gamepad.';
  let state: PadState = {available:true, focused:false, pads:[]};
  let closed = false, started = false;
  const handlers = new Map<symbol, (value: PadState) => void>();
  function send(action: string) {
    const message = {type:prefix + action};
    if (wire) wire.send(message); else owner.postMessage(message, '*');
  }
  function subscribe() {
    if (started || closed) return;
    started = true;
    if (wire) send('subscribe');
    else void Promise.resolve(guest.napplet?.shell?.ready()).then(() => { if (!closed) send('subscribe'); });
  }
  const updateProjection = projectBrowser(() => state, subscribe, !granted);
  function receive(raw: unknown) {
    if (closed || !raw || typeof raw !== 'object' || !('type' in raw) || raw.type !== prefix + 'state') return;
    const {type: _type, ...next} = raw as PadState & {type:string};
    for (const pad of next.pads) {
      if (!pad) continue;
      pad.buttons.forEach(Object.freeze);
      Object.freeze(pad.buttons); Object.freeze(pad.axes); Object.freeze(pad);
    }
    Object.freeze(next.pads);
    state = Object.freeze(next);
    updateProjection?.(state);
    for (const handle of Array.from(handlers.keys())) {
      try { handlers.get(handle)?.(state); } catch { /* Each guest listener is independent. */ }
    }
  }
  const onWindow = (event: MessageEvent) => { if (event.isTrusted && event.source === owner) receive(event.data); };
  const detach = wire?.listen(receive);
  if (!wire) window.addEventListener('message', onWindow);
  if (granted) guest.napplet = {...guest.napplet, gamepad:Object.freeze({
    getGamepads: () => state.pads,
    get available() { return state.available; },
    get focused() { return state.focused; },
    onChange(handler: (value: PadState) => void) {
      if (typeof handler !== 'function') throw new TypeError('Invalid controller listener');
      const handle = Symbol();
      handlers.set(handle, handler);
      return {close() { handlers.delete(handle); }};
    },
  })};
  if (granted) subscribe();
  window.addEventListener('pagehide', () => {
    if (started) send('unsubscribe');
    closed = true; handlers.clear(); detach?.(); window.removeEventListener('message', onWindow);
  }, {once:true});
}

/** Kehto's guest bootstrap serializes each binding and its helper functions. */
export function grantedGamepad(wire: GuestBindingTransport, install: typeof installGamepad, project: typeof projectBrowserGamepad) { install(wire, true, project); }
export function browserGamepad(wire: GuestBindingTransport, install: typeof installGamepad, project: typeof projectBrowserGamepad) { install(wire, false, project); }

export function injectGamepad(html: string, granted: boolean): string {
  // Window-transport guests must wait for the authenticated shell.ready exchange.
  const bootstrap = /<script data-kehto-nip5d-injection>[\s\S]*?<\/script>/;
  if (!bootstrap.test(html)) throw Error('Gamepad binding requires the shell bootstrap');
  return html.replace(bootstrap, value => value + '<script>(' + installGamepad.toString() + ')(undefined,' + granted + ',(' + projectBrowserGamepad.toString() + '));</script>');
}


/** Install capture before the Kehto prelude or any publisher listeners. */
export function guardGamepadEvents(html: string): string {
  function guard() {
    const stop = Function.prototype.call.bind(Event.prototype.stopImmediatePropagation);
    const block = (event: Event) => { if (event.isTrusted) stop(event); };
    window.addEventListener('gamepadconnected', block, true);
    window.addEventListener('gamepaddisconnected', block, true);
  }
  const head = /<meta http-equiv="Content-Security-Policy" content="[^"]*">/;
  if (!head.test(html)) throw Error('Gamepad event guard requires the leading host CSP');
  return html.replace(head, match => match + '<script>(' + guard.toString() + ')()</script>');
}
