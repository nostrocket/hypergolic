import {sandboxedFrame} from './guest-frame';

/** This runs in a fresh opaque document containing only shell code. */
function inspectControllerAccess() {
  window.addEventListener('message', event => {
    if (!event.isTrusted || event.source !== parent || event.ports.length !== 1) return;
    const reply = event.ports[0]!;
    const readers = ['getGamepads', 'webkitGetGamepads', 'webkitGamepads', 'mozGetGamepads', 'msGetGamepads'];
    const isolated = readers.every(name => {
      if (!(name in navigator)) return true;
      try {
        const reader = Reflect.get(navigator, name);
        if (typeof reader === 'function') Reflect.apply(reader, navigator, []);
        return false;
      } catch (error) { return error instanceof DOMException && error.name === 'SecurityError'; }
    });
    reply.postMessage(isolated);
    reply.close();
  }, {once:true});
}

/** A policy string alone does not establish that this WebView implements the directive. */
export function checkGamepadIsolation() {
  const frame = sandboxedFrame();
  frame.hidden = true;
  const channel = new MessageChannel();
  const {promise, resolve} = (() => {
    let finish!: (result: boolean) => void;
    const promise = new Promise<boolean>(done => { finish = done; });
    return {promise, resolve:finish};
  })();
  const finish = (passed: boolean) => {
    window.clearTimeout(timer);
    channel.port1.close();
    channel.port2.close();
    frame.remove();
    resolve(passed);
  };
  const timer = window.setTimeout(() => finish(false), 10_000);
  channel.port1.onmessage = event => finish(event.isTrusted && event.data === true);
  channel.port1.onmessageerror = () => finish(false);
  frame.addEventListener('load', () => {
    try { frame.contentWindow!.postMessage(null, '*', [channel.port2]); }
    catch { finish(false); }
  }, {once:true});
  frame.srcdoc = '<!doctype html><script>(' + inspectControllerAccess.toString() + ')()</script>';
  document.body.append(frame);
  return {result:promise, close:() => finish(false)};
}
