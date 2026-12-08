import type {NeighborCatalog} from './catalog.ts';
import {NEARBY, type NeighborScope, type Route} from './catalog-types.ts';
import {neighborLink} from './native.ts';
import type {NativeRegistration} from '../runtime/capability-protocol.ts';

export const registrationKey = (r: NativeRegistration) => JSON.stringify([r.user, r.epoch, r.sessionId, r.generation]);
type Binding = {
  registration: NativeRegistration; scope: NeighborScope; addresses: Set<string>; revision: number;
  released: boolean; tail: Promise<void>; stop(): void;
};
const bindings = new Map<string, Binding>();
type Destination = {conversationName?: string; address: string; wireKey: string; peerKey?: string; peers: {peerKey: string; session: string}[]};

function destination(address: string, route: Route): Destination {
  return {address, wireKey: route.wireKey, ...(route.conversationName ? {conversationName:route.conversationName} : {}), ...(route.peerKey ? {peerKey: route.peerKey} : {}),
    peers: route.peers.flatMap(({peerKey,session,offer}) => (offer?.relayWrite ?? route.wireKey===NEARBY) ? [{peerKey,session}] : [])};
}
function replace(catalog: NeighborCatalog, binding: Binding) {
  const revision = ++binding.revision;
  const write = async () => {
    const current = () => !binding.released && revision === binding.revision;
    if (!current()) return;
    binding.scope.assertActive();
    async function resolve(address:string) {
      try {
        const target=destination(address,await catalog.resolve(binding.scope,address));
        return target.peers.length ? [target] : [];
      } catch (error) {
        if (!(error instanceof Error && error.message==='not found')) throw error;
        binding.addresses.delete(address);
        return [];
      }
    }
    // A document can use many distinct addresses over its lifetime. Resolve bounded
    // batches so a route refresh does not exhaust the shared SQLite work queue.
    const rows=Array.from(binding.addresses);
    const routes:Destination[]=[];
    const collect=async(start:number):Promise<void>=>{
      if (!current() || start>=rows.length) return;
      const result=await Promise.all(rows.slice(start,start+8).map(resolve));
      routes.push(...result.flat());
      await collect(start+8);
    };
    await collect(0);
    if (!current()) return;
    binding.scope.assertActive();
    await neighborLink.setRoutes(JSON.stringify(binding.registration), JSON.stringify(routes));
  };
  binding.tail = binding.tail.catch(() => {}).then(write);
  return binding.tail;
}

/** Only the trusted catalog may install destinations for native signing and dispatch. */
export async function bindPublicationDestination(catalog: NeighborCatalog, registration: NativeRegistration,
  scope: NeighborScope, address:string) {
  if (!registration.domains.includes('outbox')) return;
  const key = registrationKey(registration);
  let binding = bindings.get(key);
  if (!binding) {
    binding = {registration, scope, addresses: new Set(), revision: 0, released: false, tail: Promise.resolve(), stop() {}};
    const row = binding;
    binding.stop = catalog.onChange(scope, () => { void replace(catalog, row).catch(() => releaseDestinations(registration)); });
    bindings.set(key, binding);
  }
  // Keep recently used signing destinations. A saved address can be bound again on demand.
  binding.addresses.delete(address);
  binding.addresses.add(address);
  if (binding.addresses.size>256) binding.addresses.delete(binding.addresses.values().next().value!);
  await flush(catalog, binding);
}
async function flush(catalog: NeighborCatalog, binding: Binding) {
  await replace(catalog, binding);
  while (!binding.released) {
    const latest = binding.tail;
    await latest;
    if (latest === binding.tail) return;
  }
  throw Error('denied');
}
export async function refreshDestinations(catalog: NeighborCatalog, user: string) {
  await Promise.all(Array.from(bindings.values()).flatMap(binding=>binding.scope.user===user?[flush(catalog,binding)]:[]));
}
export function releaseDestinations(registration: NativeRegistration) {
  const key = registrationKey(registration), binding = bindings.get(key);
  if (!binding) return;
  binding.released = true;
  binding.stop();
  bindings.delete(key);
  void neighborLink.setRoutes(JSON.stringify(registration), '[]').catch(() => {});
}
