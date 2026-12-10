import type {TrustedUser} from '../storage/ports.ts';
import type {RequestHistory} from '../runtime/request-history.ts';
import {utf8Bytes} from '../storage/codec.ts';
import type {CapabilityReadAdmission} from '../runtime/capability-read-admission.ts';
import {publicCatalog} from './catalog-snapshot.ts';
import type {CatalogHandler, RoutingCatalog} from './routing-catalog.ts';

export type ReadCatalog = (owner: TrustedUser, signal: AbortSignal) => Promise<ReturnType<typeof publicCatalog>>;

export function createCatalogRead(catalog: RoutingCatalog,
  cached: (owner: TrustedUser, handler: CatalogHandler, signal: AbortSignal) => Promise<boolean>,
  compatible: (handler: CatalogHandler) => boolean): ReadCatalog {
  let checking = false;
  let last: {user:string; until:number} | undefined;
  return async (owner, signal) => {
    owner.assertActive();
    if (checking || last?.user === owner.user && Date.now() < last.until) throw Error('catalog busy');
    checking = true;
    try {
      const source = await catalog.inspect(owner, {signal});
      const available = new Set<CatalogHandler>();
      // Check one body at a time. A guest query never initiates relay or artifact downloads.
      const candidates = source.handlers.filter(handler => handler.manifest.kind === 35129 && compatible(handler));
      async function verifyAt(index: number): Promise<void> {
        const handler = candidates[index];
        if (!handler) return;
        owner.assertActive();
        if (await cached(owner, handler, signal)) available.add(handler);
        return verifyAt(index + 1);
      }
      await verifyAt(0);
      owner.assertActive();
      return publicCatalog(source, handler => available.has(handler) && compatible(handler));
    } finally { checking = false; last = {user:owner.user, until:Date.now() + 5_000}; }
  };
}

export async function catalogReply(raw: Record<string,unknown>, granted: boolean, user: string,
  seen: RequestHistory, pending: CapabilityReadAdmission, active: () => void, read?: ReadCatalog,
  onFailure?: (reason?: 'catalog unavailable') => void) {
  if (!granted || typeof raw.id !== 'string' || !raw.id || utf8Bytes(raw.id) > 128) {
    onFailure?.();
    return null;
  }
  const header = {type:'catalog.get.result', id:raw.id};
  const unavailable = () => {
    const reason = 'catalog unavailable';
    onFailure?.(reason);
    return JSON.stringify({...header, error:reason});
  };
  if (Object.keys(raw).length !== 2 || seen.claim(raw.id, 'catalog.get') || !read) return unavailable();
  try {
    const snapshot = await pending.schedule(active, signal => read({user, assertActive:active}, signal));
    active();
    const result = JSON.stringify({...header, snapshot});
    // Leave headroom for the native transport's encoded response envelope.
    return utf8Bytes(result) <= 512 * 1024 ? result : unavailable();
  } catch { active(); return unavailable(); }
}
