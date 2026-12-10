import type { NativeRegistration } from './capability-protocol.ts';
import type { RequestHistory } from './request-history.ts';
import type { ShellDatabase } from '../storage/database.ts';
import { LIMITS } from '../storage/ports.ts';
import { utf8Bytes } from '../storage/codec.ts';

const unavailable = { available: false, health: 'unknown' } as const;
const methods = ['naps', 'services', 'relays', 'eventCache', 'media', 'nappletStorage', 'scopes', 'scope'];

/** Project only the caller's verified grant and its own versioned shared namespace. */
export async function systemSnapshot(request: Record<string, unknown>, owner: NativeRegistration,
  database: ShellDatabase, history: RequestHistory, assertActive: () => void) {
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
  const media = {available: has('media'), health: has('media') ? 'unknown' : 'unavailable'};
  switch (method) {
    case 'naps':
      return reply({naps: ['shell', ...owner.domains].map(domain => ({domain, supported: true}))});
    case 'services':
      return reply({services: [{name: 'capability-broker', available: true, health: 'ok'}]});
    case 'relays':
      return reply({relays: [], error: 'unavailable'});
    case 'eventCache':
      return reply({status: unavailable, error: 'unavailable'});
    case 'media':
      return reply({status: media});
    case 'scopes':
      return reply({scopes: ['storage', 'media'].map(scopeStatus)});
    case 'scope':
      if (name === 'media') return reply({scope: {...scopeStatus(name), details: {}}});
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
