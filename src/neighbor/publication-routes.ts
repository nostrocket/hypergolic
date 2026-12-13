import type {NeighborCatalog} from './catalog.ts';
import {NEARBY, type NeighborScope, type Route} from './catalog-types.ts';
import {neighborLink} from './native.ts';
import type {NativeRegistration} from '../runtime/capability-protocol.ts';

export const registrationKey = (r: NativeRegistration) => JSON.stringify([r.user, r.epoch, r.sessionId, r.generation]);
type Binding = {
  registration: NativeRegistration; scope: NeighborScope; addresses: Set<string>; revision: number;
  routes: Map<string, WatchedDestination>;
  released: boolean; tail: Promise<void>; stop(): void;
};
const bindings = new Map<string, Binding>();
type Destination = {conversationName?: string; address: string; wireKey: string; peerKey?: string; peers: {peerKey: string; session: string}[]};
type WatchedDestination = {value: Destination; stop(): void};

function destination(address: string, route: Route): Destination {
  return {address, wireKey: route.wireKey, ...(route.conversationName ? {conversationName:route.conversationName} : {}), ...(route.peerKey ? {peerKey: route.peerKey} : {}),
    peers: route.peers.flatMap(({peerKey,session,offer}) => (offer?.relayWrite ?? route.wireKey===NEARBY) ? [{peerKey,session}] : [])};
}
function setNativeRoutes(binding: Binding, routes: Map<string, WatchedDestination>) {
  // Both native calls are synchronous so a later refresh cannot overtake a withdrawal.
  neighborLink.setRoutes(JSON.stringify(binding.registration), JSON.stringify(Array.from(routes.values(), row => row.value)));
}
function stopWatching(routes: Map<string, WatchedDestination>) {
  for (const row of routes.values()) row.stop();
  routes.clear();
}
async function watch(catalog: NeighborCatalog, binding: Binding, address: string, routes: Map<string, WatchedDestination>) {
  let retired = false;
  const retire = () => {
    retired = true;
    if (routes.delete(address) && binding.routes === routes) {
      neighborLink.removeRoute(JSON.stringify(binding.registration),address);
    }
  };
  try {
    const {route,stop} = await catalog.resolveForPublication(binding.scope,address,retire);
    const value = destination(address,route);
    if (retired || !value.peers.length) stop();
    else routes.set(address,{value,stop});
  } catch (error) {
    if (!(error instanceof Error && error.message === 'not found')) throw error;
    return address;
  }
}
function replace(catalog: NeighborCatalog, binding: Binding) {
  const revision = ++binding.revision;
  const write = async () => {
    const current = () => !binding.released && revision === binding.revision;
    const routes = new Map<string, WatchedDestination>();
    try {
      const addresses = Array.from(binding.addresses);
      // Keep SQLite work bounded and settle the whole batch before disposing its watches.
      for (let start = 0; current() && start < addresses.length; start += 8) {
        const batch = await Promise.allSettled(addresses.slice(start,start+8).map(address => watch(catalog,binding,address,routes)));
        const failure = batch.find(result => result.status === 'rejected');
        if (failure) throw failure.reason;
        if (current()) for (const result of batch) {
          if (result.status === 'fulfilled' && result.value) binding.addresses.delete(result.value);
        }
      }
      if (!current()) return;
      binding.scope.assertActive();
      setNativeRoutes(binding,routes);
      stopWatching(binding.routes);
      binding.routes = routes;
    } finally {
      if (binding.routes !== routes) stopWatching(routes);
    }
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
    binding = {registration, scope, addresses: new Set(), routes:new Map(), revision: 0, released: false, tail: Promise.resolve(), stop() {}};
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
  stopWatching(binding.routes);
  setNativeRoutes(binding,binding.routes);
}
