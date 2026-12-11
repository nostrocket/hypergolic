import {DIRECTORY, virtualName} from './documents.ts';
import type {NativeRegistration} from '../runtime/capability-protocol.ts';
import type {ShellDatabase} from '../storage/database.ts';

type Change = {watchId:string; path:string; kind:'unknown'};
type Listener = (path:string, subtree:boolean) => void;
const databases = new WeakMap<ShellDatabase,Map<string,Set<Listener>>>();
const ownerKey = (owner: NativeRegistration) => JSON.stringify([owner.user,owner.publisher,owner.appId]);
export function announceFileChange(database: ShellDatabase, owner: NativeRegistration, path: unknown, subtree = false) {
  const name = virtualName(path);
  if (typeof name !== 'string' || !name) return;
  for (const listen of databases.get(database)?.get(ownerKey(owner)) ?? []) listen(DIRECTORY + '/' + name,subtree);
}

export function createFileWatches(database: ShellDatabase, owner: NativeRegistration, newId: () => string) {
  const watches = new Map<string,{path:string;recursive:boolean}>();
  const pending = new Map<string,Change>();
  const key = ownerKey(owner);
  let closed = false;
  function changed(path: string, subtree: boolean) {
    for (const [watchId,watch] of watches) {
      const prefix = watch.path === '/' ? '/' : watch.path + '/';
      const child = path.startsWith(prefix) && (watch.recursive || !path.slice(prefix.length).includes('/'));
      const ancestor = subtree && watch.path.startsWith(path + '/');
      if (path === watch.path || ancestor || child) {
        const visible = ancestor ? watch.path : path;
        // Changes are advisory. Keep one invalidation per watch under load.
        const previous = pending.get(watchId);
        pending.set(watchId,{watchId,path:previous && previous.path !== visible ? watch.path : visible,kind:'unknown'});
      }
    }
  }
  function attach() {
    let scopes = databases.get(database);
    if (!scopes) { scopes = new Map(); databases.set(database,scopes); }
    let listeners = scopes.get(key);
    if (!listeners) { listeners = new Set(); scopes.set(key,listeners); }
    listeners.add(changed);
  }
  function detach() {
    const scopes = databases.get(database);
    const listeners = scopes?.get(key);
    listeners?.delete(changed);
    if (!listeners?.size) scopes?.delete(key);
  }
  return {
    revoke() { closed = true; detach(); watches.clear(); pending.clear(); },
    async dispatch(request: Record<string,unknown>, active: () => void) {
      if (closed || owner.fsProfile !== 'documents-tree-v1') return {error:'unsupported'};
      active();
      if (request.type === 'fs.__changes') {
        if (Object.keys(request).length !== 2) return {error:'invalid-data'};
        const changes = [...pending.values()]; pending.clear(); return {changes};
      }
      if (request.type === 'fs.unwatch') {
        if (Object.keys(request).length !== 3 || typeof request.watchId !== 'string') return {error:'invalid-data'};
        watches.delete(request.watchId); pending.delete(request.watchId);
        if (!watches.size) detach();
        return {};
      }
      const options = request.options ?? {};
      if (Object.keys(request).some(key => !['id','type','path','options'].includes(key)) ||
          !options || typeof options !== 'object' || Array.isArray(options) || Object.keys(options).some(key => key !== 'recursive') ||
          ('recursive' in options && typeof options.recursive !== 'boolean')) return {error:'invalid-data'};
      const name = virtualName(request.path);
      if (typeof name !== 'string') return name;
      const path = request.path === '/' ? '/' : name ? DIRECTORY + '/' + name : DIRECTORY;
      const stat = await database.document?.({...owner,assertActive:active},{type:'fs.stat',path});
      active();
      if (closed || !stat?.metadata) return {error:stat?.error ?? 'not-found'};
      if (watches.size >= 8) return {error:'quota-exceeded'};
      const watchId = newId();
      watches.set(watchId,{path,recursive:'recursive' in options && options.recursive === true});
      attach(); return {watchId};
    },
  };
}
