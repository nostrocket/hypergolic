import {captureCvmDirectoryRead, CVM_DIRECTORY_READ} from '../cvm/cvm-directory-bridge.ts';
import {CVM_DIRECTORY_PROFILE} from '../cvm/cvm-profile.ts';
import {CvmError} from '../cvm/cvm-contract.ts';
import {captureDirectPublish, DIRECT_PREPARE} from '../relay/direct-contract.ts';
import type {createDirectPublications} from '../relay/direct-publication.ts';
import {catalogReply, type ReadCatalog} from '../routing/catalog-read.ts';
import {CountRequestError, unavailableCount, type CountRequest, type CountResult} from '../count/count-contract.ts';
import type {SystemProbes} from './system-snapshot.ts';
import {createFileWatches} from '../files/file-watches.ts';
import {dispatchFile,type DeviceFile} from '../files/file-broker.ts';
import {encryptedEvent} from '../security/encrypted-event.ts';
import { RequestHistory } from './request-history.ts';
import { systemSnapshot } from './system-snapshot.ts';
import {CapabilityReadAdmission, CapabilityReadBusy} from './capability-read-admission.ts';
import {readCommon} from '../common/common-service.ts';
import {commonFailure,type CommonRequest} from '../common/common-contract.ts';
import {DELIVERY_CANCEL, DELIVERY_STATUS, parseDeliveryControl} from '../outbox/delivery-contract.ts';
import {DurableDeliveryError, type DurableDelivery} from '../outbox/durable-delivery.ts';
import {BOOKMARK_PREPARE, BOOKMARK_SUPPORT_REQUEST, parseBookmarkMutation} from '../lists/bookmarks-contract.ts';
import {BookmarkMutationError, type createBookmarkMutations} from '../lists/bookmark-mutation.ts';
import {LIST_PREPARE,recommendationMutation,isRecord as listRecord} from '../lists/napplet-recommendations.ts';
import type { createCatalogRecommendations } from '../napplets/catalog-recommendation.ts';
import type { OutboxReadService } from '../outbox/read-service.ts';
import { outboxReadFailure, OutboxQueryError, type OutboxReadRequest } from '../outbox/query-contract.ts';
import type { IdentityDataPort } from '../identity/identity-service.ts';
import { identityFailure, type IdentityRequest } from '../identity/identity-contract.ts';
import { createResourceBroker, type ResourceHost } from '../resources/resource-broker.ts';
import type { RelayQueryService } from '../network/native-relay-query.ts';
import type { ShellDatabase } from '../storage/database.ts';
import { ShellStorageError, type StringStorage } from '../storage/ports.ts';
import { utf8Bytes } from '../storage/codec.ts';
import { CAPABILITY_LIMITS, DEFERRED_IDENTITY_OPERATIONS, decodeNativeRegistration, decodeNativeRequest, identityResult,
  parseCapabilityRequest, refusedIdentityReply, storageFailure, queryFailure, type CapabilityReply, type CapabilityRequest,
  type NativeRegistration } from './capability-protocol.ts';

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
  readonly readCatalog?: ReadCatalog;
  readonly relayStatus?: SystemProbes['relays'];
  readonly diagnostics?: import('./napplet-diagnostics.ts').NappletDiagnostics;
  readonly registration: NativeRegistration;
  /** Must also check the selected identity epoch/revision and workspace session membership. */
  assertActive(): void;
}
function storageError(error: unknown): string {
  if (error instanceof ShellStorageError) {
    if (error.code === 'QUOTA_EXCEEDED') return 'storage quota exceeded';
    if (error.code === 'BUSY') return 'storage busy';
    if (error.code === 'STORAGE_INDETERMINATE') return 'storage result uncertain';
    if (error.code === 'INVALID_INPUT') return 'invalid storage request';
  }
  return 'storage unavailable';
}
async function operate(storage: StringStorage, request: CapabilityRequest): Promise<CapabilityReply> {
  const base = { type: `${request.type}.result`, id: request.id };
  if (!('scope' in request)) throw new Error('Storage operation required');
  switch (request.type) {
    case 'storage.get': return { ...base, value: await storage.get(request.key!, request.scope) };
    case 'storage.keys': return { ...base, keys: await storage.keys(request.scope) };
    case 'storage.set': await storage.set(request.key!, request.value!, request.scope); return base;
    case 'storage.remove': await storage.remove(request.key!, request.scope); return base;
  }
}
async function operateStorage(database: ShellDatabase, registration: NativeRegistration, request: CapabilityRequest, active: () => void) {
  const {user, publisher, appId, version, instanceId} = registration;
  const binding = database.bindStorage({user, publisher, appId, version, instanceId, assertActive: active});
  try { return await operate(binding.port, request); }
  catch (error) { return storageFailure(request, storageError(error))!; }
  finally { binding.revoke(); }
}
async function readQuery(request: Extract<CapabilityRequest, {type: 'relay.query'}>, queries: RelayQueryService | undefined, pending: CapabilityReadAdmission, active: () => void, allowAuthor: (author: string) => boolean): Promise<CapabilityReply> {
  if (!queries) return queryFailure(request, 'relay query unavailable or busy')!;
  try {
    const events = await pending.schedule(active, signal => queries.query(request.filters, signal, active, true));
    return {type: 'relay.query.result', id: request.id, events: events.filter(({event}) => !encryptedEvent(event.kind, event.content) && (allowAuthor(event.pubkey)))};
  }
  catch (error) { return queryFailure(request, error instanceof CapabilityReadBusy ? 'relay query unavailable or busy' : 'relay query failed')!; }
}
async function readOutboxQuery(request: OutboxReadRequest, service: OutboxReadService | undefined, registration: NativeRegistration, pending: CapabilityReadAdmission, active: () => void, nativeToken: string, allowAuthor: (author: string) => boolean): Promise<CapabilityReply> {
  if (!service) return outboxReadFailure(request, 'policy denied')!;
  const options = {appData:registration.appData,partialAuthorRoutes:true as const};
  try {
    if (request.type === 'outbox.getEvent') {
      if (!service.getEvent) return outboxReadFailure(request,'policy denied')!;
      const result = await pending.schedule(active,signal => service.getEvent!(request,registration.user,signal,active,nativeToken,options));
      if (result.result && !allowAuthor(result.result.event.pubkey)) {
        return outboxReadFailure(request, 'not found')!;
      }
      return {type:'outbox.getEvent.result',id:request.id,...result};
    }
    if (request.type === 'outbox.resolveRelays') {
      if (!service.resolveRelays) return outboxReadFailure(request,'policy denied')!;
      const result = await pending.schedule(active,signal => service.resolveRelays!(request,registration.user,signal,active));
      const {relays,source,missingAuthors} = result;
      return {type:'outbox.resolveRelays.result',id:request.id,plan:{relays,source,...(missingAuthors.length ? {missingAuthors} : {})}};
    }
    const result = await pending.schedule(active, signal => service.query(request, registration.user, signal, active, nativeToken,options));
    return {type: 'outbox.query.result', id: request.id, events: result.events.filter(({event}) => allowAuthor(event.pubkey)), ...(result.incomplete ? {incomplete: true} : {})};
  } catch (error) {
    const allowed = ['invalid filter', 'relay timeout', 'relay list unavailable', 'policy denied', 'no authors', 'not found'];
    return outboxReadFailure(request, error instanceof CapabilityReadBusy ? 'policy denied' :
      error instanceof OutboxQueryError && allowed.includes(error.message) ? error.message : 'relay list unavailable')!;
  }
}
async function readIdentity(request: IdentityRequest, service: IdentityDataPort | undefined, registration: NativeRegistration, pending: CapabilityReadAdmission, active: () => void): Promise<CapabilityReply> {
  if (request.type === 'identity.getPublicKey') return identityResult(request,service?.publicKey?.(registration.user,registration.epoch) ?? '');
  if (!service) return request.visibility === 'private' ? identityFailure(request, 'private bookmarks unavailable') : identityResult(request,registration.user);
  const deferred = DEFERRED_IDENTITY_OPERATIONS.includes(request.type);
  if (!deferred && pending.size >= 2) return identityFailure(request, 'identity data busy');
  const read = (signal: AbortSignal) => service.read(request, registration, signal, active);
  try {return await (deferred ? pending.schedule(active, read) : pending.run(active, read));}
  catch (error) {return identityFailure(request, error instanceof CapabilityReadBusy ? 'identity data busy' : 'identity data unavailable');}
}
function countFailure(payload:unknown, error:string): CapabilityReply | null {
  if (!payload || typeof payload !== 'object' || !('type' in payload) || payload.type !== 'count.query' ||
      !('id' in payload) || typeof payload.id !== 'string' || !payload.id || utf8Bytes(payload.id)>128) return null;
  return {type:'count.query.result',id:payload.id,ok:false,error};
}
function invalidRequestReply(payload: unknown, {domains}: NativeRegistration, shellUser:string): CapabilityReply | null {
  const common = domains.includes('common') ? commonFailure(payload) : null;
  const relay = domains.includes('relay') ? queryFailure(payload, 'invalid relay query') : null;
  const storage = domains.includes('storage') ? storageFailure(payload, 'invalid storage request') : null;
  const outbox = domains.includes('outbox') ? outboxReadFailure(payload, 'invalid filter') : null;
  return common ?? relay ?? storage ?? outbox ?? (domains.includes('identity') ? refusedIdentityReply(payload, shellUser, 'invalid identity request') : null);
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

async function fileReply(database: ShellDatabase, registration: NativeRegistration, request: Record<string,unknown>,
  type: string, seen: RequestHistory, watches: ReturnType<typeof createFileWatches>, active: () => void, title: string | undefined, trace: CapabilityOwner['diagnostics'], browse?: () => Promise<DeviceFile>) {
  const id = request.id;
  if (!registration.domains.includes('fs') || registration.fixture !== 'published' || typeof id !== 'string' || !id || id.length > 128) {
    trace?.requestFailed(type, true);
    return null;
  }
  const watch = type === 'fs.watch' || type === 'fs.unwatch' || type === 'fs.__changes';
  const fields = type !== 'fs.__changes' && seen.claim(id,type) ? {error:'conflict'} :
    watch ? await watches.dispatch(request,active) :
    await dispatchFile(database, registration, request, active,browse,title).catch(() => ({error:'io-error'}));
  if ('error' in fields) trace?.requestFailed(type, false, fields.error);
  return JSON.stringify({type:type + '.result',id,...fields});
}

async function prepareList(row: Record<string,unknown>, seen: RequestHistory, pending: CapabilityReadAdmission,
  recommendations: ReturnType<typeof createCatalogRecommendations>, active: () => void) {
  if (typeof row.id!=='string' || !/^[a-zA-Z0-9_-]{1,80}$/.test(row.id) || seen.claim(row.id, LIST_PREPARE)) return null;
  let result:object;
  if (Object.keys(row).length===3 && listRecord(row.mutation)) {
    const mutation=recommendationMutation(row.mutation);
    if ('error' in mutation) return null;
    result=await pending.schedule(active, signal=>recommendations.prepareMutation(mutation,signal,active));
  } else {
    const {coordinate,create}=row;
    if (Object.keys(row).length!==4 || typeof coordinate!=='string' || coordinate.length>512 || typeof create!=='boolean') return null;
    result=await pending.schedule(active, signal=>recommendations.prepareAddition(coordinate,create,signal,active));
  }
  return JSON.stringify({type:LIST_PREPARE + '.result',id:row.id,result});
}

async function bookmarkReply(row: Record<string, unknown>, type: string, registration: NativeRegistration, seen: RequestHistory,
  pending: CapabilityReadAdmission, bookmarks: ReturnType<typeof createBookmarkMutations>, active: () => void) {
  const {id} = row;
  if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,80}$/.test(id) || seen.claim(id, type)) return null;
  const base = {type: type + '.result', id};
  try {
    if (type === BOOKMARK_SUPPORT_REQUEST && Object.keys(row).length === 2) {
      const supported = await bookmarks.supported(registration.user);
      active();
      return JSON.stringify({...base, supported});
    }
    if (type !== BOOKMARK_PREPARE || Object.keys(row).length !== 3 || !row.mutation ||
      typeof row.mutation !== 'object' || Array.isArray(row.mutation)) return null;
    const mutation = parseBookmarkMutation(row.mutation as Record<string, unknown>);
    if ('error' in mutation) return JSON.stringify({...base, error: mutation.error});
    const result = await pending.schedule(active, signal => bookmarks.prepare(registration.user, registration.generation, id, mutation, signal, active));
    return JSON.stringify({...base, result});
  } catch (error) {
    active();
    return JSON.stringify({...base, error: error instanceof BookmarkMutationError ? error.message : 'list-unavailable'});
  }
}
function createNeighborCapability(registration:NativeRegistration, owner:CapabilityOwner, seen:RequestHistory) {
  let revoked = false;
  const registered = () => { if (revoked) throw Error('revoked'); owner.assertActive(); };
  let module: Promise<typeof import('../neighbor/broker.ts')> | undefined;
  return {
    revoke() { revoked = true; void module?.then(service => service.revokeNeighbor(registration)).catch(() => {}); },
    async dispatch(row:Record<string,unknown>, type:string, active:()=>void) {
      const trace = owner.diagnostics;
      if (registration.fixture !== 'published' || !registration.domains.includes('neighbor') || typeof row.id !== 'string' || !row.id || row.id.length > 128) {
        trace?.requestFailed(type, true);
        return null;
      }
      if (['neighbor.create', 'neighbor.invite', 'neighbor.leave', 'neighbor.mute', 'neighbor.setOffer'].includes(type) && seen.claim(row.id, type)) {
        trace?.requestFailed(type, false, 'denied');
        return JSON.stringify({type:type+'.result',id:row.id,error:'denied'});
      }
      module ??= import('../neighbor/broker.ts');
      const service = await module;
      active();
      const fields = await service.dispatchNeighbor(registration,row,active,registered,owner.title);
      if ('error' in fields) trace?.requestFailed(type, false, fields.error);
      return JSON.stringify({...fields,type:type + '.result',id:row.id});
    },
  };
}

async function cvmDirectoryReply(payload: unknown, queries: RelayQueryService, seen: RequestHistory,
  pending: CapabilityReadAdmission, active: () => void): Promise<string | null> {
  const {id, operation, timeoutMs} = captureCvmDirectoryRead(payload);
  if (seen.claim(id, CVM_DIRECTORY_READ)) return null;
  const base = {type: CVM_DIRECTORY_READ + '.result', id};
  const deadline = performance.now() + timeoutMs;
  const assertBeforeDeadline = () => {
    active();
    if (performance.now() >= deadline) throw new CvmError('relay timeout');
  };
  try {
    const response = await pending.schedule(assertBeforeDeadline, async signal => {
      const {readCvmDirectory} = await import('../cvm/cvm-directory-read.ts');
      assertBeforeDeadline();
      return readCvmDirectory(queries, operation, signal, assertBeforeDeadline);
    });
    assertBeforeDeadline();
    return JSON.stringify({...base, response});
  } catch (error) {
    active();
    return JSON.stringify({...base, error: performance.now() >= deadline ? 'relay timeout' :
      error instanceof CvmError ? error.code : 'policy denied'});
  }
}

async function readCountReply(request: CountRequest, count: RelayQueryService['count'], pending: CapabilityReadAdmission,
  token: string, active: () => void): Promise<CapabilityReply> {
  let answer: CountResult;
  try {
    answer = count ? await pending.schedule(active, signal => count(token, request, signal, active)) : unavailableCount(request.options);
  } catch (error) {
    active();
    answer = error instanceof CapabilityReadBusy ? {ok: false, error: 'too-expensive'} : unavailableCount(request.options);
  }
  return {type: 'count.query.result', id: request.id, ...answer};
}

async function readCommonReply(request:CommonRequest, registration:NativeRegistration, pending:CapabilityReadAdmission,
  active:()=>void, services:Parameters<typeof readCommon>[4]) {
  const work = (signal:AbortSignal) => readCommon(request,registration,signal,active,services);
  try {
    return request.type === 'common.getProfile' || request.type === 'common.follows'
      ? await pending.schedule(active,work) : await work(new AbortController().signal);
  } catch { active(); return commonFailure(request,'relay-timeout')!; }
}

async function directPrepareReply(row: Record<string, unknown>, registration: NativeRegistration,
  seen: RequestHistory, pending: CapabilityReadAdmission, active: () => void, direct: ReturnType<typeof createDirectPublications> | undefined) {
  const {id} = row;
  if (registration.fixture !== 'published' || !registration.domains.includes('relay') ||
      typeof id !== 'string' || !id || id.length > 128) return null;
  const base = {type: DIRECT_PREPARE + '.result', id};
  try {
    if (!direct || Object.keys(row).length !== 3 || seen.claim(id, DIRECT_PREPARE)) throw Error('encrypted publication unavailable');
    const request = captureDirectPublish(row.request, registration.user);
    if (request.id !== id) throw Error('invalid direct-message request');
    const event = await pending.run(active, signal => direct.prepare(registration, request, signal, active));
    active();
    return JSON.stringify({...base, event});
  } catch (error) {
    active();
    const message = error instanceof Error && ['selected signer cannot encrypt','recipient relays unavailable'].includes(error.message)
      ? error.message : 'encrypted publication unavailable';
    return JSON.stringify({...base, error: message});
  }
}

async function durableDeliveryReply(payload: Record<string, unknown>, type: typeof DELIVERY_STATUS | typeof DELIVERY_CANCEL,
  registration: NativeRegistration, seen: RequestHistory, live: () => void, delivery: DurableDelivery | undefined) {
  if (!registration.domains.includes('outbox') || registration.fixture !== 'published') return null;
  const control = parseDeliveryControl(payload);
  const base = {type:type + '.result',id:control.id};
  try {
    if (!delivery || seen.claim(control.id,type)) throw new DurableDeliveryError('delivery unavailable');
    const result = await delivery.control(registration,control.deliveryId,type === DELIVERY_CANCEL,live);
    live();
    return JSON.stringify({...base,result});
  } catch (error) {
    live();
    return JSON.stringify({...base,error:error instanceof DurableDeliveryError ? error.message : 'delivery unavailable'});
  }
}

interface ReadServices {
  database: ShellDatabase;
  queries?: RelayQueryService | undefined;
  identityData?: IdentityDataPort | undefined;
  outbox?: OutboxReadService | undefined;
  direct?: ReturnType<typeof createDirectPublications> | undefined;
  delivery?: DurableDelivery | undefined;
}

async function readCapability(payload: unknown, type: unknown, registration: NativeRegistration,
  {database, queries, identityData, outbox, direct, delivery}: ReadServices, seen: RequestHistory, pending: CapabilityReadAdmission,
  token: string, active: () => void, trace: CapabilityOwner['diagnostics']) {
  if (type === DELIVERY_STATUS || type === DELIVERY_CANCEL) {
    return durableDeliveryReply(payload as Record<string, unknown>, type, registration, seen, active, delivery);
  }
  if (type === DIRECT_PREPARE) {
    return directPrepareReply(payload as Record<string, unknown>, registration, seen, pending, active, direct);
  }
  const keyForReply = () => type === 'identity.getPublicKey' && registration.domains.includes('identity')
    ? identityData?.publicKey?.(registration.user,registration.epoch) ?? '' : '';
  let request: CapabilityRequest;
  try { request = parseCapabilityRequest(payload); }
  catch (error) {
    const failure = (registration.domains.includes('count') && countFailure(payload,error instanceof CountRequestError ? error.code : 'invalid-filter')) || invalidRequestReply(payload, registration,keyForReply());
    const reply = failure ? JSON.stringify(failure) : null;
    trace?.requestFailed(type, !failure);
    return reply;
  }
  const domain = request.type.split('.')[0]!;
  if (!registration.domains.includes(domain)) { trace?.requestFailed(type, true); return null; }
  if (seen.claim(request.id, request.type)) {
    const failure = countFailure(request,'policy-denied') ?? refusedIdentityReply(request, keyForReply(), 'request already used or session limit reached') ?? commonFailure(request) ?? outboxReadFailure(request, 'policy denied') ?? queryFailure(request, 'request already used or session limit reached') ?? storageFailure(request, 'request already used or session limit reached');
    const reply = failure ? JSON.stringify(failure) : null;
    return reply;
  }
  const allowAuthor = (author: string) => identityData?.allowsRelayAuthor?.(registration.user, author) ?? true;
  let result: CapabilityReply;
  if (domain === 'common') {
    result = await readCommonReply(request as CommonRequest,registration,pending,active,{queries,identity:identityData,outbox,token});
  } else if (request.type === 'count.query') {
    result = await readCountReply(request, queries?.count, pending, token, active);
  } else if (request.type === 'outbox.query' || request.type === 'outbox.getEvent' || request.type === 'outbox.resolveRelays') result = await readOutboxQuery(request, outbox, registration, pending, active, token, allowAuthor);
  else if (request.type === 'relay.query') result = await readQuery(request, queries, pending, active, allowAuthor);
  else if (domain === 'identity') result = await readIdentity(request as IdentityRequest, identityData, registration, pending, active);
  else result = await operateStorage(database, registration, request, active);
  active();
  if ('error' in result || ('ok' in result && result.ok === false)) trace?.requestFailed(type);
  return JSON.stringify(result);
}

/** One broker per registered native view. It is never passed into the WebView. */
export function createCapabilityBroker(database: ShellDatabase, native: NativeCapabilityPort, owner: CapabilityOwner, queries?: RelayQueryService, closeRelay?: (request:unknown)=>void, resources?: ResourceHost, identityData?: IdentityDataPort, outbox?: OutboxReadService, closeOutbox?: (request:unknown)=>void, recommendations?: ReturnType<typeof createCatalogRecommendations>, bookmarks?: ReturnType<typeof createBookmarkMutations>, delivery?: DurableDelivery) {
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
  const dispatch = capabilityDispatcher(native, expected, assertActive, async (payload, token, active) => {
    const trace = owner.diagnostics;
    const row = payload as Record<string, unknown>;
    const type = payload && typeof payload === 'object' && 'type' in payload ? payload.type : null;
    if (type === CVM_DIRECTORY_READ) {
      return registration.fixture === 'published' && registration.cvmProfile === CVM_DIRECTORY_PROFILE &&
        !registration.legacyReadOnly && queries ? cvmDirectoryReply(payload, queries, seen, pending, active) : null;
    }
    if (typeof type === 'string' && type.startsWith('system.')) {
      const result = await systemSnapshot(row, registration, database, seen, active, probes);
      if (result && 'error' in result) trace?.requestFailed(type);
      return result ? JSON.stringify(result) : null;
    }
    if (typeof type === 'string' && type.startsWith('neighbor.')) return neighbor.dispatch(row, type, active);
    if (type === 'catalog.get') {
      return catalogReply(row, registration.domains.includes('catalog'), registration.user,
        seen, pending, active, owner.readCatalog, trace ? reason => trace.requestFailed(type, reason === undefined, reason) : undefined);
    }
    if (typeof type === 'string' && type.startsWith('fs.')) {
      return fileReply(database, registration, row, type, seen, watches, active, owner.title, trace,
        native.pickDeviceFile ? () => native.pickDeviceFile!(token) : undefined);
    }
    if (type === 'outbox.close' || type === 'relay.close') {
      if (type === 'outbox.close' && registration.domains.includes('outbox')) closeOutbox?.(payload);
      if (type === 'relay.close' && registration.domains.includes('relay')) closeRelay?.(payload);
      return null;
    }
    if (typeof type === 'string' && type.startsWith('resource.')) {
      return (await resource?.dispatch(payload, {nativeToken: token, assertActive: active})) ?? null;
    }
    if (bookmarks && (type === BOOKMARK_PREPARE || type === BOOKMARK_SUPPORT_REQUEST) &&
        ['lists','identity','relay'].every(domain => registration.domains.includes(domain))) {
      return bookmarkReply(row, type, registration, seen, pending, bookmarks, active);
    }
    if (type === LIST_PREPARE && registration.domains.includes('lists') && registration.domains.includes('relay') && recommendations) {
      return prepareList(row, seen, pending, recommendations, active);
    }
    const response = await readCapability(payload, type, registration, {database, queries, identityData, outbox, direct:owner.direct, delivery}, seen, pending,
      token, active, trace);
    if (type === 'identity.getProfile' && response && !('error' in JSON.parse(response))) profileRead = true;
    return response;
  });
  return Object.freeze({
    revoke() { disposed = true; watches.revoke(); resource?.revoke(); pending.revoke(); neighbor.revoke(); },
    dispatch,
  });
}
