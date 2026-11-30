import {parseQueryFilters, QUERY_LIMITS} from '../network/relay-query-contract.ts';
import type {NativeRegistration} from '../runtime/capability-protocol.ts';
import type {NeighborCatalog} from './catalog.ts';
import {getNeighborCatalog} from './catalog-native.ts';
import {NeighborError, type NeighborScope} from './catalog-types.ts';
import {NeighborChanges} from './change-feed.ts';
import {runNeighborOperation} from './guest-operations.ts';
import {connectedNeighbor, nearbyReady, observeNeighborEvents, refreshNearbyConnections} from './link-service.ts';
import {NeighborOutboxReads} from './outbox-reads.ts';
import {fetchEvents} from './peer-content.ts';
import {registrationKey, releaseDestinations, rememberDestinations} from './publication-routes.ts';
import {neighborOperations, parseNeighborRequest} from './wire.ts';

export {beginNeighborPair} from './link-service.ts';
interface Document {
  outbox:NeighborOutboxReads; relay:NeighborOutboxReads; scope:NeighborScope; listener?:{id:string;feed:NeighborChanges};
}
const documents=new Map<string,Document>();
observeNeighborEvents((user, target, event) => {
  for (const doc of documents.values()) {
    if (doc.scope.user !== user) continue;
    try { doc.scope.assertActive(); } catch { continue; }
    doc.outbox.observe(target,event);
    doc.relay.observe(target,event);
  }
});
export function revokeNeighbor(registration: NativeRegistration) {
  const key = registrationKey(registration);
  documents.get(key)?.listener?.feed.close();
  documents.get(key)?.outbox.close();
  documents.get(key)?.relay.close();
  documents.delete(key);
  releaseDestinations(registration);
}
function handle(value: unknown): string {
  if (typeof value !== 'string' || !value.trim() || value.length > 128) throw new NeighborError('invalid');
  return value;
}
async function consume(doc: Document, catalog: NeighborCatalog, registration: NativeRegistration,
  request: Record<string,unknown>, active: () => void) {
  if (request.type === 'neighbor.changes' || request.type === 'neighbor.unwatch') {
    const id = handle(request.listener);
    if (request.type === 'neighbor.unwatch') {
      if (doc.listener?.id === id) { doc.listener.feed.close(); delete doc.listener; }
      return {};
    }
    if (doc.listener && doc.listener.id !== id) throw new NeighborError('denied');
    doc.listener ??= {id, feed: new NeighborChanges(cb => catalog.onChange(doc.scope, cb))};
    return {events: await doc.listener.feed.next(active)};
  }
  if (typeof request.type === 'string' && request.type.startsWith('neighbor.outbox')) {
    if (!registration.domains.includes('outbox')) throw new NeighborError('denied');
    return await doc.outbox.dispatch(catalog, doc.scope, request, active);
  }
  if (!registration.domains.includes('relay')) throw new NeighborError('denied');
  const id = handle(request.subId);
  if (request.type==='neighbor.close') return doc.relay.stop(id);
  if (request.type==='neighbor.poll') {
    try { return await doc.relay.poll(catalog,doc.scope,id,active); }
    catch (error) {
      if (error instanceof NeighborError && error.code==='not found') {
        doc.relay.stop(id); return {error:'revoked'};
      }
      throw error;
    }
  }
  if (request.type!=='neighbor.subscribe') return {error:'unsupported'};
  if (typeof request.address!=='string') throw new NeighborError('invalid');
  return doc.relay.subscribe(catalog,doc.scope,id,parseQueryFilters(request.filters),[request.address],QUERY_LIMITS.events,active);
}
function addresses(result: Record<string,unknown>) {
  const rows: unknown[] = [];
  if (Array.isArray(result.neighborhoods)) rows.push(...result.neighborhoods);
  if (Array.isArray(result.peers)) rows.push(...result.peers);
  if (result.neighborhood) rows.push(result.neighborhood);
  return rows.flatMap(row => row && typeof row === 'object' && 'address' in row && typeof row.address === 'string' ? [row.address] : []);
}
export async function dispatchNeighbor(registration: NativeRegistration, request: Record<string, unknown>,
  active: () => void, registrationActive: () => void, title?: string): Promise<Record<string,unknown>> {
  active();
  if (registration.fixture !== 'published' || !registration.domains.includes('neighbor')) return {error:'denied'};
  const key = registrationKey(registration);
  let doc = documents.get(key);
  if (!doc) {
    const {user, publisher, appId} = registration;
    const remote:ConstructorParameters<typeof NeighborOutboxReads>[0]=(catalog,scope,source,wire,mode,filters)=>{
      const peer = connectedNeighbor(scope,source.peerKey,source.session);
      return peer && !peer.ephemeral ? fetchEvents(catalog,peer,wire,mode,filters) : undefined;
    };
    doc={outbox:new NeighborOutboxReads(remote),relay:new NeighborOutboxReads(remote),scope:{user,publisher,appId,assertActive:registrationActive}};
    documents.set(key, doc);
  }
  try {
    const catalog = await getNeighborCatalog();
    await nearbyReady(registration.user);
    active();
    if (!neighborOperations.has(String(request.type))) return await consume(doc, catalog, registration, request, active);
    const operation = parseNeighborRequest(request);
    const result = await runNeighborOperation(catalog, operation, registration, {...doc.scope, assertActive:active}, title);
    active();
    const destinations = addresses(result);
    if (destinations.length) await rememberDestinations(catalog, registration, doc.scope, destinations);
    if (!['neighbor.info','neighbor.list','neighbor.peers'].includes(operation.type)) await refreshNearbyConnections(doc.scope);
    active();
    return result;
  } catch (error) {
    if (error instanceof NeighborError) return {error:error.code};
    return {error:error instanceof Error && error.message === 'invalid' ? 'invalid' : 'denied'};
  }
}
