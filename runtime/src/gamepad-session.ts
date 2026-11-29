import {gamepadFocusChange} from './resource-media';

import {createGamepadReader, type ControllerReading, type Pad} from './gamepad-reader';

export type PadState = {
  available: boolean; focused: boolean; reason?: 'blocked' | 'unavailable'; pads: (Pad | null)[];
};
const clamp = (n: number, min: number, max: number) => Number.isFinite(n) ? Math.min(max, Math.max(n, min)) : 0;
function snapshot(reading: ControllerReading, focused: boolean): PadState {
  if (!reading.available) return {...reading, focused:false};
  const pads = Array.from(reading.pads, pad => pad?.connected ? {
    index:pad.index, id:pad.id, mapping:pad.mapping, connected:true, timestamp:focused ? pad.timestamp : 0,
    axes:Array.from(pad.axes, n => focused ? clamp(n, -1, 1) : 0),
    buttons:Array.from(pad.buttons, button => ({
      value:focused ? clamp(button.value, 0, 1) : 0,
      pressed:focused && button.pressed,
      touched:focused && (button.touched ?? button.pressed),
    })),
  } : null);
  return {available:true, focused, pads};
}

export function createGamepadSession(sessionId: string, granted: boolean, deliver: (value: object) => void,
  live: () => boolean, focused: () => boolean) {
  let subscribed = false, closed = false, animation = 0;
  let last: string | undefined;
  let initialSnapshots = 0;
  const reader = createGamepadReader(sessionId, () => publish());
  let windowStart = performance.now(), subscriptions = 0;
  const type = granted ? 'gamepad.state' : 'hypergolic.gamepad.state';
  function cancelFrame() {
    if (animation) cancelAnimationFrame(animation);
    animation = 0;
  }
  function publish() {
    if (closed || !subscribed || !live()) return;
    const reading = reader.read();
    if (!reading) return;
    // A selected native controller target does not need a WebView keyboard responder.
    const state = snapshot(reading, focused() && !document.hidden && (reader.native || document.hasFocus()));
    const fingerprint = JSON.stringify(state);
    if (initialSnapshots > 0 || last !== fingerprint) {
      last = fingerprint;
      const count = Math.max(1, initialSnapshots);
      initialSnapshots = 0;
      for (let i = 0; i < count; i++) deliver({type, ...state});
    }
    // Connection events wake an idle session, including one with neutral input.
    if (!reader.native && state.focused && state.pads.some(Boolean)) {
      if (!animation) animation = requestAnimationFrame(() => { animation = 0; publish(); });
    } else cancelFrame();
  }
  const refresh = () => publish();
  const windowEvents = [gamepadFocusChange, 'focus', 'blur'] as const;
  for (const event of windowEvents) window.addEventListener(event, refresh);
  document.addEventListener('visibilitychange', refresh);
  function unsubscribe() {
    subscribed = false;
    initialSnapshots = 0;
    last = undefined;
    reader.observe(false);
    cancelFrame();
  }
  const prefix = granted ? 'gamepad.' : 'hypergolic.gamepad.';
  function receive(value: unknown): boolean {
    if (!value || typeof value !== 'object' || !('type' in value) || typeof value.type !== 'string' ||
        !(value.type.startsWith('gamepad.') || value.type.startsWith('hypergolic.gamepad.'))) return false;
    if (!closed && live() && Object.keys(value).length === 1) {
      if (value.type === prefix + 'subscribe') {
        const now = performance.now();
        if (now - windowStart >= 1000) { windowStart = now; subscriptions = 0; }
        if (++subscriptions <= 8) {
          subscribed = true;
          initialSnapshots++;
          reader.observe(true);
          publish();
        }
      }
      if (value.type === prefix + 'unsubscribe') unsubscribe();
    }
    return true;
  }
  return {receive, refresh, close() {
    closed = true;
    unsubscribe();
    for (const event of windowEvents) window.removeEventListener(event, refresh);
    document.removeEventListener('visibilitychange', refresh);
  }};
}
