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
type Destination = {address: string; wireKey: string; peerKey?: string; peers: {peerKey: string; session: string}[]};

function destination(address: string, route: Route): Destination {
  return {address, wireKey: route.wireKey, ...(route.peerKey ? {peerKey: route.peerKey} : {}),
    peers: route.peers.flatMap(({peerKey,session,offer}) => (offer?.relayWrite ?? route.wireKey===NEARBY) ? [{peerKey,session}] : [])};
}
function replace(catalog: NeighborCatalog, binding: Binding) {
  const revision = ++binding.revision;
  const write = async () => {
    const current = () => !binding.released && revision === binding.revision;
    if (!current()) return;
    binding.scope.assertActive();
    const resolved=await Promise.all(Array.from(binding.addresses,async address=>{
      try {
        const target=destination(address,await catalog.resolve(binding.scope,address));
        return target.peers.length ? [target] : [];
      } catch (error) {
        if (!(error instanceof Error && error.message==='not found')) throw error;
        binding.addresses.delete(address);
        return [];
      }
    }));
    const routes=resolved.flat();
    if (!current()) return;
    binding.scope.assertActive();
    await neighborLink.setRoutes(JSON.stringify(binding.registration), JSON.stringify(routes));
  };
  binding.tail = binding.tail.catch(() => {}).then(write);
  return binding.tail;
}

/** Only the trusted catalog may install destinations for native signing and dispatch. */
export async function rememberDestinations(catalog: NeighborCatalog, registration: NativeRegistration,
  scope: NeighborScope, addresses: readonly string[]) {
  if (!registration.domains.includes('outbox')) return;
  const key = registrationKey(registration);
  let binding = bindings.get(key);
  if (!binding) {
    binding = {registration, scope, addresses: new Set(), revision: 0, released: false, tail: Promise.resolve(), stop() {}};
    const row = binding;
    binding.stop = catalog.onChange(scope, () => { void replace(catalog, row).catch(() => releaseDestinations(registration)); });
    bindings.set(key, binding);
  }
  for (const address of addresses) binding.addresses.add(address);
  // The bound also applies at the native bridge. Keep all addresses already returned by this registration.
  if (binding.addresses.size > 256) { releaseDestinations(registration); throw Error('denied'); }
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
