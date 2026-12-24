import { createNeighborCapability } from '../neighbor/capability.ts';
import type { createDirectReceiver } from '../relay/direct-receive.ts';
import type { createDirectPublications } from '../relay/direct-publication.ts';
import { type ReadCatalog } from '../routing/catalog-read.ts';
import type { SystemProbes } from './system-snapshot.ts';
import { createFileWatches } from '../files/file-watches.ts';
import { type DeviceFile } from '../files/file-broker.ts';
import { RequestHistory } from './request-history.ts';
import { CapabilityReadAdmission } from './capability-read-admission.ts';
import { createResourceBroker } from '../resources/resource-broker.ts';
import type { ShellDatabase } from '../storage/database.ts';
import { ShellStorageError } from '../storage/ports.ts';
import { utf8Bytes } from '../storage/codec.ts';
import { CAPABILITY_LIMITS,decodeNativeRegistration,decodeNativeRequest,type NativeRegistration } from './capability-protocol.ts';

import { capabilityEntry } from './capability-registry.ts';
import { readRequest } from './capability-handlers.ts';
import type { BrokerServices } from './capability-services.ts';

/** Native module only. take is single-use and returns a native-held immutable snapshot.
 * isActive is synchronous and checks native revocation and monotonic expiry, not an RN event mirror.
 * finish independently rechecks native view/generation before delivering the original reply. */
export interface NativeCapabilityPort {
  newInstanceId?(): string;
  getMediaSessionCount?(sessionId:string,generation:string):Promise<0|1|null>;
  pickDeviceFile?(token: string): Promise<DeviceFile>;
  take(token: string): string | null;
  isActive(token: string): boolean;
  finish(token: string, response: string | null): void;
}
export interface CapabilityOwner {
  readonly title?: string;
  readonly direct?: ReturnType<typeof createDirectPublications> | undefined;
  readonly directReceiver?: ReturnType<typeof createDirectReceiver> | undefined;
  readonly readCatalog?: ReadCatalog;
  readonly relayStatus?: SystemProbes['relays'];
  readonly diagnostics?: import('./napplet-diagnostics.ts').NappletDiagnostics;
  readonly registration: NativeRegistration;
  /** Must also check the selected identity epoch/revision and workspace session membership. */
  assertActive(): void;
}
function finishCapability(native: NativeCapabilityPort, token: string, response: string | null, active: () => void): void {
  // A revoked owner never receives a stale successful result, even if COMMIT already finished.
  try { active(); } catch { response = null; }
  const bounded = response !== null && utf8Bytes(response) <= CAPABILITY_LIMITS.messageBytes ? response : null;
  try { native.finish(token, bounded); } catch { /* Native expiry retains the final denial boundary. */ }
}

function capabilityDispatcher(native: NativeCapabilityPort, expected: string, assertActive: (token: string) => void,
  route: (payload: unknown, token: string, active: () => void) => Promise<string | null>) {
  return async (token: string): Promise<void> => {
    let response: string | null = null;
    let claimed = false;
    const active = () => assertActive(token);
    try {
      const raw = native.take(token);
      if (raw === null) return;
      claimed = true;
      const captured = decodeNativeRequest(raw);
      if (JSON.stringify(captured.registration) !== expected) return;
      active();
      response = await route(captured.request, token, active);
    } catch { response = null; }
    finally {
      if (claimed) finishCapability(native, token, response, active);
    }
  };
}

/** One broker per registered native view. It is never passed into the WebView. */
export function createCapabilityBroker(database: ShellDatabase, native: NativeCapabilityPort, owner: CapabilityOwner, services: BrokerServices = {}) {
  const {resources, identityData} = services;
  const registration = decodeNativeRegistration(owner.registration);
  const expected = JSON.stringify(registration);
  const resource = resources ? createResourceBroker(resources, owner) : null;
  const seen = new RequestHistory(CAPABILITY_LIMITS.sessionRequests);
  let profileRead = false;
  const probes: SystemProbes = {
    relays:() => owner.relayStatus?.(),
    media:async () => native.getMediaSessionCount?.(registration.sessionId,registration.generation) ?? null,
    cache:async active => profileRead ? identityData?.profileCacheUsage?.(registration,active) ?? null : null,
  };
  const watches = createFileWatches(database,registration,() => native.newInstanceId?.() ?? crypto.randomUUID());
  const neighbor = createNeighborCapability(registration,owner,seen);
  let disposed = false;
  const pending = new CapabilityReadAdmission();
  const assertActive = (token: string): void => {
    if (disposed || !native.isActive(token)) throw new ShellStorageError('REVOKED');
    owner.assertActive();
  };
  const shared = {registration, owner, native, database, services, seen, pending, resource, watches, neighbor, probes};
  const dispatch = capabilityDispatcher(native, expected, assertActive, async (payload, token, active) => {
    const trace = owner.diagnostics;
    const type = payload && typeof payload === 'object' && 'type' in payload ? payload.type : null;
    const context = {...shared, payload, token, active, trace};
    const reply = typeof type === 'string' && type.includes('.') ? capabilityEntry(type.slice(0, type.indexOf('.')))?.reply : undefined;
    const response = reply ? await reply({...context, type: String(type)}) : await readRequest({...context, type});
    if (type === 'identity.getProfile' && response && !('error' in JSON.parse(response))) profileRead = true;
    return response;
  });
  return Object.freeze({
    revoke() { disposed = true; watches.revoke(); resource?.revoke(); pending.revoke(); neighbor.revoke(); },
    dispatch,
  });
}
