import type {NappletMessage} from '@kehto/runtime';
import type {GuestBindingTransport} from './guest-port';
import type {createNativeClient} from './native-client';
import {secureUuidV4} from './secure-random-compat';

export function installFileFacade(wire: GuestBindingTransport | undefined, newId: () => string) {
  const guest = window as Window & {napplet?:{fs?:object; shell?:{ready():Promise<unknown>}}};
  const parent = window.parent;
  const pending = new Map<string,{type:string;field:string;resolve:(value:unknown)=>void;reject:(error:Error)=>void;timer:number}>();
  const listeners = new Set<(change:unknown) => void>();
  let closed = false;
  function call(method:string, field:string, fields:object = {}) {
    if (closed || pending.size >= 4) return Promise.reject(Error('quota-exceeded'));
    const type = 'fs.' + method, id = newId();
    return new Promise((resolve,reject) => {
      const timer = window.setTimeout(() => { pending.delete(id); reject(Error('io-error')); },method === 'pickFile' ? 123_000 : 28_000);
      pending.set(id,{type,field,resolve,reject,timer});
      void Promise.resolve(wire ? undefined : guest.napplet?.shell?.ready()).then(() => {
        if (!pending.has(id)) return;
        const message = {type,id,...fields};
        if (wire) wire.send(message); else parent.postMessage(message,'*');
      }).catch(() => {clearTimeout(timer);pending.delete(id);reject(Error('io-error'));});
    });
  }
  function receive(raw:unknown) {
    if (!raw || typeof raw !== 'object') return;
    const result = raw as Record<string,unknown>;
    if (result.type === 'fs.changed' && result.change && typeof result.change === 'object') {
      for (const listener of Array.from(listeners)) { try { listener(result.change); } catch { /* Isolate subscribers. */ } }
      return;
    }
    if (typeof result.id !== 'string') return;
    const row = pending.get(result.id);
    if (!row || row.type + '.result' !== result.type) return;
    clearTimeout(row.timer);pending.delete(result.id);
    if (typeof result.error === 'string') row.reject(Error(result.error)); else row.resolve(result[row.field]);
  }
  const listener = (e:MessageEvent) => { if (e.isTrusted && e.source === parent) receive(e.data); };
  const detach = wire?.listen(receive);
  if (!wire) window.addEventListener('message',listener);
  window.addEventListener('pagehide',() => {
    closed = true;detach?.();window.removeEventListener('message',listener);
    for (const row of pending.values()) {clearTimeout(row.timer);row.reject(Error('cancelled'));}
    pending.clear();listeners.clear();
  },{once:true});
  guest.napplet = {...guest.napplet,fs:Object.freeze({
    info:() => call('info','info'),
    stat:(path:string) => call('stat','metadata',{path}),
    list:(path:string) => call('list','entries',{path}),
    read:(path:string,options?:object) => call('read','result',{path,options}),
    write:(path:string,data:string,options?:object) => call('write','result',{path,data,options}),
    pickFile:(options?:object) => call('pickFile','result',{options}),
    pickSaveFile:(options?:object) => call('pickSaveFile','result',{options}),
    pickFiles:(options?:object) => call('pickFiles','result',{options}),
    pickDirectory:(options?:object) => call('pickDirectory','result',{options}),
    mkdir:(path:string,options?:object) => call('mkdir','',{path,options}),
    move:(fromPath:string,toPath:string) => call('move','',{fromPath,toPath}),
    remove:(path:string,recursive?:boolean) => call('remove','',{path,recursive}),
    watch:(path:string,options?:object) => call('watch','watchId',{path,options}),
    unwatch:(watchId:string) => call('unwatch','',{watchId}),
    onChanged:(listener:(change:unknown) => void) => {
      if (typeof listener !== 'function') throw Error('invalid-data');
      listeners.add(listener);
      return {close() { listeners.delete(listener); }};
    },
  })};
}
export function injectFileFacade(html:string) {
  const head = /<meta http-equiv="Content-Security-Policy" content="[^"]*">/;
  if (!head.test(html)) throw Error('File binding requires host CSP');
  return html.replace(head,value => value + '<script>(' + installFileFacade.toString() + ')(undefined,' + secureUuidV4.toString() + ');</script>');
}
export function fileReceiver(request:ReturnType<typeof createNativeClient>['request'], send:(value:object)=>void, live:()=>boolean, hasFocus:()=>boolean) {
  const watched = new Set<string>();
  let timer: number | undefined;
  let closed = false;
  async function poll() {
    timer = undefined;
    if (closed || !live() || !watched.size) return;
    try {
      const message = {type:'fs.__changes',id:secureUuidV4()};
      const result = await request(message as NappletMessage);
      if (!closed && live() && 'changes' in result && Array.isArray(result.changes)) for (const change of result.changes) {
        if (change && typeof change.watchId === 'string' && watched.has(change.watchId)) send({type:'fs.changed',change});
      }
    } catch { /* Advisory invalidations resume while this endpoint remains live. */ }
    schedule();
  }
  let polling = false;
  function schedule() {
    if (timer !== undefined || closed || !live() || !watched.size) return;
    timer = window.setTimeout(() => {
      if (polling) { timer = undefined; return; }
      polling = true;
      void poll().finally(() => { polling = false; });
    },750);
  }
  function receive(value:Record<string,unknown>) {
    if (closed || !live() || typeof value.type !== 'string' || typeof value.id !== 'string' || !value.id || value.id.length > 128) return;
    const {type,id} = value;
    const error = (code:string) => { if (live()) send({type:type + '.result',id,error:code}); };
    if (type.startsWith('fs.__')) { error('unsupported'); return; }
    if (type.startsWith('fs.pick') && !hasFocus()) { error('policy-denied'); return; }
    void request({...value,type,id} as NappletMessage).then(result => {
      if (closed || !live()) return;
      if (type === 'fs.watch' && 'watchId' in result && typeof result.watchId === 'string') { watched.add(result.watchId); schedule(); }
      if (type === 'fs.unwatch' && !('error' in result && result.error) && typeof value.watchId === 'string') watched.delete(value.watchId);
      send(result);
    }, () => error('io-error'));
  }
  return Object.assign(receive,{close() { closed = true; window.clearTimeout(timer); watched.clear(); }});
}
