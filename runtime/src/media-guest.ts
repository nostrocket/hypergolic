import type {GuestBindingTransport} from './guest-transport.ts';
import type {MediaAction, MediaCommand, MediaEvent, MediaMetadata, MediaOwner, MediaState, SaveStatus} from './media-wire.ts';

declare const __MEDIA_PREVIEW__: boolean;
declare const __FEED_BASE_PREVIEW__: boolean;

type Handler = (message: unknown) => void;
type Topic = Exclude<MediaEvent['type'], 'media.session.create.result'>;
type Session = {owner: MediaOwner; ended: boolean; latest: Map<Topic, unknown>; handlers: Map<Topic, Set<Handler>>};
type Request = {owner: unknown; revision?: string; save?: true; settle(result: object): void};

export function deliverMediaEvent(raw: object, pending: Map<string, Request>, sessions: Map<string, Session>,
    notify: (handler: Handler, value: unknown) => void): void {
  const message = raw as MediaEvent;
  if (typeof __MEDIA_PREVIEW__ !== 'undefined' && __MEDIA_PREVIEW__ && message.type === 'media.experimental.unavailable') {
    const request = pending.get(message.id);
    if (request?.revision) request.settle({});
    return;
  }
  if (typeof __FEED_BASE_PREVIEW__ !== 'undefined' && __FEED_BASE_PREVIEW__ && message.type === 'media.experimental.feedDirectory') {
    const request = pending.get(message.id);
    if (request?.revision === 'feed') request.settle({directory:message.directory});
    return;
  }
  if (typeof __MEDIA_PREVIEW__ !== 'undefined' && __MEDIA_PREVIEW__ && message.type === 'media.experimental.recovered') {
    const request = pending.get(message.id);
    if (request?.revision === message.revision && !request.save)
      request.settle({revision:message.revision, index:message.index, position:message.position});
    return;
  }
  if (typeof __MEDIA_PREVIEW__ !== 'undefined' && __MEDIA_PREVIEW__ && message.type === 'media.experimental.saveStatus.result') {
    const request = pending.get(message.id);
    const {revision, state, completed, index, savedMask} = message;
    if (request?.save && request.revision === revision)
      request.settle({revision, state, completed, index, ...(savedMask === undefined ? {} : {savedMask})});
    return;
  }
  if (message.type === 'media.session.create.result') {
    const request = pending.get(message.id);
    if (!request || (typeof __MEDIA_PREVIEW__ !== 'undefined' && __MEDIA_PREVIEW__ && request.revision)) return;
    if ('error' in message) {request.settle({error: message.error}); return;}
    if (typeof message.sessionId !== 'string' || !message.sessionId || sessions.has(message.sessionId) || message.owner !== request.owner) {
      request.settle({error: 'Invalid media session result.'}); return;
    }
    sessions.set(message.sessionId, {owner: message.owner, ended: false, latest: new Map(), handlers: new Map()});
    request.settle({sessionId: message.sessionId, owner: message.owner});
    return;
  }
  // Lookup replies above have no session.
  const session = sessions.get((message as Extract<MediaEvent, {sessionId: string}>).sessionId);
  if (!session || session.ended) return;
  let value: unknown;
  switch (message.type) {
    case 'media.command': {
      if (session.owner !== 'napplet') return;
      const {action, value: parameter, reason} = message;
      value = Object.freeze({action, ...(parameter !== undefined && {value: parameter}), ...(reason !== undefined && {reason})});
      break;
    }
    case 'media.experimental.snapshot': {
      if (!(typeof __MEDIA_PREVIEW__ !== 'undefined' && __MEDIA_PREVIEW__) || session.owner !== 'shell') return;
      const {ready, rate, sleep, saved, download, fast} = message;
      const {revision, index, waiting} = message;
      value = Object.freeze({ready, rate, sleep, saved, download, fast, ...(revision && {revision, index, waiting})});
      break;
    }
    case 'media.state': {
      if (session.owner !== 'shell') return;
      const {type: _type, sessionId: _sessionId, ...state} = message;
      value = Object.freeze(state);
      break;
    }
    case 'media.capabilities':
      if (session.owner !== 'shell') return;
      value = Object.freeze([...message.actions]);
      break;
    case 'media.controls':
      value = Object.freeze([...message.controls]);
      break;
    case 'media.session.ended':
      value = Object.freeze({sessionId: message.sessionId, ...(message.reason !== undefined && {reason: message.reason})});
      break;
    default: return;
  }
  const handlers = Array.from(session.handlers.get(message.type) ?? []);
  if (message.type === 'media.session.ended') {
    session.ended = true;
    session.handlers.clear();
    session.latest.clear();
  }
  if (message.type !== 'media.command') session.latest.set(message.type, value);
  for (const handler of handlers) notify(handler, value);
}

/** Serialized into packaged guests with Media access. It closes over the installed Media binding. */
export function createListeningPreview({pending, post, send, subscribe, isClosed}: {
  pending: Map<string, Request>;
  post(message: object): void;
  send(sessionId: string, owner: 'shell', message: object): void;
  subscribe(sessionId: string, topic: 'media.experimental.snapshot', handler: Handler): {close():void};
  isClosed(): boolean;
}) {
  const lookup = <T>(prefix: 'feed'|'resume'|'save', message: object, revision: string,
      select: (result: object) => T | null, timeout: number, failure?: string) => {
    const pattern = prefix === 'feed' ? /^https:\/\/[a-zA-Z0-9.-]+(?::443)?\/[a-zA-Z0-9._/-]*$/ : /^[a-f0-9]{32}$/;
    if (isClosed() || pending.size >= 4 || typeof revision !== 'string' || revision.length > 1024 || !pattern.test(revision))
      return failure ? Promise.reject(new Error(failure)) : Promise.resolve(null);
    const id = prefix + '-' + Array.from(crypto.getRandomValues(new Uint8Array(16)), v => v.toString(16).padStart(2,'0')).join('');
    return new Promise<T | null>((resolve, reject) => {
      const settle = (result: object) => {
        pending.delete(id); clearTimeout(timer);
        if (failure && 'error' in result) { reject(new Error(failure)); return; }
        resolve(select(result));
      };
      const timer = setTimeout(() => settle({error:true}), timeout);
      pending.set(id, {owner:'shell', revision: prefix === 'feed' ? 'feed' : revision, ...(prefix === 'save' && {save:true}), settle});
      try { post({...message, id}); } catch { settle({error:true}); }
    });
  };
  const querySave = (type: 'media.experimental.saveStatus'|'media.experimental.cancelSave', revision: string) => {
    const failure = type === 'media.experimental.cancelSave'
      ? 'Could not confirm cancellation. See Offline audio on Hypergolic Home.'
      : 'Could not check offline audio status.';
    return lookup('save', {type, revision}, revision, result => 'state' in result ? result as SaveStatus : null, 900, failure);
  };
  return Object.freeze({
    planVersion: 1,
    independentSaveVersion: 1,
    saveStatus: (revision: string) => querySave('media.experimental.saveStatus', revision),
    cancelSave: (revision: string) => querySave('media.experimental.cancelSave', revision),
    ...(typeof __FEED_BASE_PREVIEW__ !== 'undefined' && __FEED_BASE_PREVIEW__ && {feedBase(url: string) {
      return lookup('feed', {type:'media.experimental.feedBase', url}, url,
        value => 'directory' in value && value.directory || null, 600);
    }}),
    recover(revision: string) {
      return lookup('resume', {type:'media.experimental.recover', revision}, revision,
        result => 'position' in result ? result : null, 900);
    },
    cancelNext: (sessionId: string) => send(sessionId, 'shell', {type:'media.experimental.listening', action:'cancel-next'}),
    watch(sessionId: string, handler: Handler) {
      const sub = subscribe(sessionId, 'media.experimental.snapshot', handler);
      send(sessionId, 'shell', {type:'media.experimental.listening', action:'observe'});
      return sub;
    },
    setRate: (sessionId: string, rate: number) => send(sessionId, 'shell', {type:'media.experimental.listening', action:'rate-' + rate}),
    setSleep: (sessionId: string, mode: string) => send(sessionId, 'shell', {type:'media.experimental.listening', action:'sleep-' + mode}),
  });
}

/** Runs in the verified guest bootstrap before publisher scripts. */
export function installMediaFacade(wire: GuestBindingTransport | undefined, deliver: typeof deliverMediaEvent,
    preview?: typeof createListeningPreview): void {
  const guest = window as Window & {napplet?: {media?: object}};
  const parentWindow = window.parent;
  const post = wire?.send ?? ((value: object) => parentWindow.postMessage(value, '*'));
  const pending = new Map<string, Request>();
  const sessions = new Map<string, Session>();
  const empty = {close() {}};
  let closed = false;
  const notify = (handler: Handler, value: unknown): void => { try { handler(value); } catch { /* Guest callbacks are independent. */ } };
  const subscribe = (sessionId: string, type: Topic, handler: Handler) => {
    if (typeof handler !== 'function') throw new TypeError('Invalid media listener');
    const session = sessions.get(sessionId);
    if (!session || session.ended && type !== 'media.session.ended') return empty;
    if (session.latest.has(type)) notify(handler, session.latest.get(type));
    if (session.ended) return empty;
    const handlers = session.handlers.get(type) ?? new Set<Handler>();
    if (handlers.size >= 16) throw new Error('Too many media listeners');
    const listener: Handler = value => handler(value);
    handlers.add(listener);
    session.handlers.set(type, handlers);
    return {close() {handlers.delete(listener);}};
  };
  const receive = (raw: unknown): void => {
    if (!closed && raw && typeof raw === 'object') deliver(raw, pending, sessions, notify);
  };
  const receiveWindow = (event: MessageEvent) => {
    if (event.isTrusted && event.source === parentWindow) receive(event.data);
  };
  const detach = wire ? wire.listen(receive) : () => window.removeEventListener('message', receiveWindow);
  if (!wire) window.addEventListener('message', receiveWindow);
  window.addEventListener('pagehide', () => {
    closed = true;
    detach();
    for (const request of pending.values()) request.settle({error: 'Media endpoint closed.'});
    sessions.clear();
  }, {once:true});
  const send = (sessionId: string, owner: MediaOwner | undefined, message: object): void => {
    const session = sessions.get(sessionId);
    if (!session || session.ended || owner && session.owner !== owner) return;
    post({...message, sessionId});
  };
  const command = (sessionId: string, command: MediaCommand): void => {
    send(sessionId, 'shell', {...command, type: 'media.command'});
  };
  const facade = Object.freeze({
    ...(typeof __MEDIA_PREVIEW__ !== 'undefined' && __MEDIA_PREVIEW__ && preview && {experimentalListening: preview({
      pending, post, send, subscribe, isClosed: () => closed,
    })}),
    createSession(options: {owner?: unknown}) {
      if (closed) return Promise.resolve({error: 'Media endpoint closed.'});
      if (pending.size >= 4 || sessions.size >= 64) return Promise.resolve({error: 'Media session limit exceeded.'});
      const random = crypto.getRandomValues(new Uint8Array(16));
      const id = 'media-' + Array.from(random, value => value.toString(16).padStart(2,'0')).join('');
      return new Promise(resolve => {
        const settle = (message: object) => {pending.delete(id); clearTimeout(timeout); resolve(message);};
        const timeout = setTimeout(() => settle({error: 'Media session creation timed out.'}), 8000);
        pending.set(id, {owner: options?.owner, settle});
        void Promise.resolve().then(() => {
          if (pending.has(id)) post({...options, type: 'media.session.create', id});
        }).catch(() => settle({error: 'Invalid media request.'}));
      });
    },
    destroySession: (sessionId: string) => send(sessionId, undefined, {type: 'media.session.destroy'}),
    updateSession: (sessionId: string, metadata: MediaMetadata) => send(sessionId, undefined, {type: 'media.session.update', metadata}),
    reportState: (sessionId: string, state: MediaState) => send(sessionId, 'napplet', {...state, type: 'media.state'}),
    reportCapabilities: (sessionId: string, actions: readonly MediaAction[]) => send(sessionId, 'napplet', {type: 'media.capabilities', actions}),
    sendCommand: (sessionId: string, action: MediaAction, value?: number) => command(sessionId, {action, ...(value !== undefined && {value})}),
    command,
    onState: (sessionId: string, handler: (state: MediaState) => void) => subscribe(sessionId, 'media.state', handler as Handler),
    onCapabilities: (sessionId: string, handler: Handler) => subscribe(sessionId, 'media.capabilities', handler),
    onEnded: (sessionId: string, handler: Handler) => subscribe(sessionId, 'media.session.ended', handler),
    onCommand: (sessionId: string, handler: Handler) => subscribe(sessionId, 'media.command', handler),
    onControls: (sessionId: string, handler: Handler) => subscribe(sessionId, 'media.controls', handler),
  });
  guest.napplet = {...guest.napplet, media: facade};
}

export function injectMediaFacade(html: string): string {
  const head = /<meta http-equiv="Content-Security-Policy" content="[^"]*">/;
  if (!head.test(html)) throw Error('Media binding requires the leading host CSP');
  const preview = typeof __MEDIA_PREVIEW__ !== 'undefined' && __MEDIA_PREVIEW__ ? ', ' + createListeningPreview.toString() : '';
  return html.replace(head, value => `${value}<script>(${installMediaFacade.toString()})(undefined, ${deliverMediaEvent.toString()}${preview});</script>`);
}
