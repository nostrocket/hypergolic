import type {NativeHost} from './native-client';

export type Pad = Pick<Gamepad, 'index' | 'id' | 'connected' | 'timestamp' | 'axes' | 'buttons'> & {mapping: string};
export type ControllerReading = {available: true; pads: readonly (Pad | null)[]} |
  {available: false; reason: 'blocked' | 'unavailable'; pads: []};
type GamepadHost = Window & {__hypergolicNativeGamepad?: boolean; HypergolicHost?: NativeHost};

function browserReading(): ControllerReading {
  try {
    if (navigator.getGamepads) return {available:true, pads:navigator.getGamepads()};
  } catch (error) {
    if (error instanceof DOMException && error.name === 'SecurityError') return {available:false, reason:'blocked', pads:[]};
  }
  return {available:false, reason:'unavailable', pads:[]};
}

/** Native WebViews share one OS controller source, including connection changes while inactive. */
export function createGamepadReader(sessionId: string, changed: () => void) {
  const host = window as GamepadHost;
  const native = host.__hypergolicNativeGamepad === true;
  let reading: ControllerReading | undefined, observing = false;
  if (native) Object.defineProperty(host, '__hypergolicGamepadState', {value(value: ControllerReading) {
    if (!observing) return;
    reading = value;
    changed();
  }});
  function observe(active: boolean) {
    if (active === observing) return;
    observing = active;
    if (native) {
      reading = undefined;
      try { host.HypergolicHost!.postMessage(JSON.stringify({type:'gamepad.observe', sessionId, active})); }
      catch { reading = {available:false, reason:'unavailable', pads:[]}; }
    } else if (active) {
      window.addEventListener('gamepadconnected', changed);
      window.addEventListener('gamepaddisconnected', changed);
    } else {
      window.removeEventListener('gamepadconnected', changed);
      window.removeEventListener('gamepaddisconnected', changed);
    }
  }
  return {native, observe, read: () => native ? reading : browserReading()};
}
