import type { NativeRegistration } from './capability-protocol.ts';
import type { RequestHistory } from './request-history.ts';
import type { ShellDatabase } from '../storage/database.ts';
import { LIMITS } from '../storage/ports.ts';
import { utf8Bytes } from '../storage/codec.ts';

const unavailable = { available: false, health: 'unknown' } as const;
const methods = ['naps', 'services', 'relays', 'eventCache', 'media', 'nappletStorage', 'scopes', 'scope'];

export interface SystemProbes {
  relays?: () => readonly {url:string;read:boolean;write:boolean;connected:boolean;health:string}[] | undefined;
  media?: () => Promise<0|1|null>;
  cache?: (assertActive:() => void) => Promise<number|null>;
}

/** Project only the caller's verified grant and its own versioned shared namespace. */
export async function systemSnapshot(request: Record<string, unknown>, owner: NativeRegistration,
  database: ShellDatabase, history: RequestHistory, assertActive: () => void, probes: SystemProbes = {}) {
  const {type, id, name} = request;
  if (typeof type !== 'string' || !type.startsWith('system.') || typeof id !== 'string' ||
      !id || utf8Bytes(id) > 128) return null;
  const method = type.slice('system.'.length);
  const reply = (fields: object) => ({type: type + '.result', id, ...fields});
  if (!methods.includes(method)) return reply({error: 'unsupported'});
  if (!owner.domains.includes('system') || history.claim(id, type)) return reply({error: 'policy denied'});
  if (Object.keys(request).length !== (method === 'scope' ? 3 : 2) ||
      (method === 'scope' && (typeof name !== 'string' || !name || utf8Bytes(name) > 128))) {
    return reply({error: method === 'scope' ? 'unknown scope' : 'unsupported'});
  }
  assertActive();
  const has = (domain: string) => owner.domains.includes(domain);
  const scopeStatus = (name: string) => ({name, available: has(name), health: has(name) ? 'unknown' : 'unavailable'});
  async function media() {
    if (!has('media')) return {available:false,health:'unavailable'};
    try {
      const count = await probes.media?.();
      assertActive();
      return count === 0 || count === 1 ? {available:true,health:'ok',activeSessions:count} : {available:true,health:'unknown'};
    } catch { assertActive(); return {available:true,health:'unknown'}; }
  }
  switch (method) {
    case 'naps':
      return reply({naps: ['shell', ...owner.domains].map(domain => ({domain, supported: true}))});
    case 'services':
      return reply({services: [{name: 'capability-broker', available: true, health: 'ok'}]});
    case 'relays': {
      if (!has('relay')) return reply({relays:[],error:'unavailable'});
      try {
        const relays = probes.relays?.();
        assertActive();
        return relays ? reply({relays}) : reply({relays:[],error:'unavailable'});
      } catch { assertActive(); return reply({relays:[],error:'probe failed'}); }
    }
    case 'eventCache': {
      if (!has('identity')) return reply({status:unavailable,error:'unavailable'});
      try {
        const bytes = await probes.cache?.(assertActive);
        assertActive();
        return typeof bytes === 'number' && Number.isSafeInteger(bytes) && bytes >= 0
          ? reply({status:{available:true,health:'ok',persistent:true,bytesUsed:bytes}})
          : reply({status:unavailable,error:'unavailable'});
      } catch { assertActive(); return reply({status:unavailable,error:'probe failed'}); }
    }
    case 'media':
      return reply({status:await media()});
    case 'scopes':
      return reply({scopes: ['storage', 'media'].map(scopeStatus)});
    case 'scope':
      if (name === 'media') {
        const {available,health,...details} = await media();
        return reply({scope:{name,available,health,details}});
      }
      if (name !== 'storage') return reply({error: 'unknown scope'});
  }
  function storage(status: {available: boolean; health: string; bytesQuota?: number; bytesUsed?: number; persistent?: boolean}, error?: string) {
    const {available, health, ...details} = status;
    const fields = method === 'scope' ? {scope: {name: 'storage', available, health, details}} : {status};
    return reply({...fields, ...(error ? {error} : {})});
  }
  if (!has('storage')) return storage({available: false, health: 'unavailable'});
  if (!database.sharedStorageUsage) return storage(unavailable, 'unavailable');
  try {
    const used = await database.sharedStorageUsage({...owner, assertActive});
    assertActive();
    return storage({available: true, health: 'ok', persistent: true, bytesQuota: LIMITS.namespaceBytes,
      bytesUsed: Math.min(LIMITS.namespaceBytes, Math.ceil(used / 4096) * 4096)});
  } catch {
    assertActive();
    return storage(unavailable, 'probe failed');
  }
}
