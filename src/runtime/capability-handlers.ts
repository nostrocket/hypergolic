import { createNeighborCapability } from '../neighbor/capability.ts';
import { cvmDirectoryReply } from '../cvm/cvm-directory-broker.ts';
import { CVM_DIRECTORY_READ } from '../cvm/cvm-directory-bridge.ts';
import { CVM_DIRECTORY_PROFILE } from '../cvm/cvm-profile.ts';
import { directQueryReply,readRelayQuery } from '../relay/query-reply.ts';
import { captureDirectPublish,DIRECT_PREPARE,DIRECT_QUERY } from '../relay/direct-contract.ts';
import type { createDirectPublications } from '../relay/direct-publication.ts';
import { catalogReply } from '../routing/catalog-read.ts';
import { CountRequestError,unavailableCount,type CountRequest,type CountResult } from '../count/count-contract.ts';
import type { SystemProbes } from './system-snapshot.ts';
import { createFileWatches } from '../files/file-watches.ts';
import { dispatchFile,type DeviceFile } from '../files/file-broker.ts';
import { RequestHistory } from './request-history.ts';
import { allowsReviewedData } from './reviewed-data-access.ts';
import { systemSnapshot } from './system-snapshot.ts';
import { CapabilityReadAdmission,CapabilityReadBusy } from './capability-read-admission.ts';
import { readCommon } from '../common/common-service.ts';
import { commonFailure,type CommonRequest } from '../common/common-contract.ts';
import { BOOKMARK_PREPARE,BOOKMARK_SUPPORT_REQUEST,parseBookmarkMutation } from '../lists/bookmarks-contract.ts';
import { BookmarkMutationError,type createBookmarkMutations } from '../lists/bookmark-mutation.ts';
import { LIST_PREPARE,recommendationMutation,isRecord as listRecord } from '../lists/napplet-recommendations.ts';
import type { createCatalogRecommendations } from '../napplets/catalog-recommendation.ts';
import type { OutboxReadService } from '../outbox/read-service.ts';
import { outboxReadFailure,OutboxQueryError,type OutboxReadRequest } from '../outbox/query-contract.ts';
import type { IdentityDataPort } from '../identity/identity-service.ts';
import { identityFailure,type IdentityRequest } from '../identity/identity-contract.ts';
import { createResourceBroker } from '../resources/resource-broker.ts';
import type { RelayQueryService } from '../network/native-relay-query.ts';
import type { ShellDatabase } from '../storage/database.ts';
import { ShellStorageError,type StringStorage } from '../storage/ports.ts';
import { utf8Bytes } from '../storage/codec.ts';
import {
DEFERRED_IDENTITY_OPERATIONS,identityResult,
parseCapabilityRequest,refusedIdentityReply,storageFailure,queryFailure,type CapabilityReply,type CapabilityRequest,
type NativeRegistration
} from './capability-protocol.ts';

import type { CapabilityOwner,NativeCapabilityPort } from './capability-broker.ts';
import type { BrokerServices } from './capability-services.ts';
import type { RelayQueryRequest } from '../network/relay-query-contract.ts';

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
      const event = result.result?.event;
      const {author, relays} = request.options;
      // A public echo alone cannot prove delivery. For a self-authored reply
      // requested from specific inboxes, disclose only actual read sources and
      // only after the same reviewed delivery has all required acknowledgements.
      const confirmed = service.confirmed;
      if (confirmed && allowsReviewedData(registration, 'outbox') && !registration.legacyReadOnly &&
          event && event.id === request.eventId && (event.kind === 1 || event.kind === 1111) &&
          event.pubkey === registration.user && author === registration.user && relays.length && result.result?.sidecar) {
        const delivered = await pending.schedule(active, () => confirmed(registration, event.id, relays, active)).catch(() => false);
        active();
        if (delivered !== null) {
          const sources = new Set(result.result.sidecar.relayHints);
          const verified = delivered && !result.incomplete && !result.error && relays.every(relay => sources.has(relay));
          return {type:'outbox.getEvent.result',id:request.id,...result,
            result:verified ? {event,sidecar:{relayHints:relays}} : {event}};
        }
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
  if (!service) return identityResult(request,registration.user);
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
  recommendations: ReturnType<typeof createCatalogRecommendations>, active: () => void, expanded: boolean) {
  if (typeof row.id!=='string' || !/^[a-zA-Z0-9_-]{1,80}$/.test(row.id) || seen.claim(row.id, LIST_PREPARE)) return null;
  let result:object;
  if (Object.keys(row).length===3 && listRecord(row.mutation)) {
    if (!expanded) return JSON.stringify({type: LIST_PREPARE + '.result', id: row.id, error:'unsupported'});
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
  if (!allowsReviewedData(registration, 'lists')) {
    return JSON.stringify({...base, ...(type === BOOKMARK_SUPPORT_REQUEST ? {supported:false} : {error:'private-items-unsupported'})});
  }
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
    if (!allowsReviewedData(registration, 'relay') || !direct || Object.keys(row).length !== 3 || seen.claim(id, DIRECT_PREPARE)) throw Error('encrypted publication unavailable');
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

/** One request from one napplet view, with everything its handler may use. */
export interface RequestContext {
  readonly payload: unknown;
  readonly type: unknown;
  readonly token: string;
  readonly active: () => void;
  readonly trace: CapabilityOwner['diagnostics'];
  readonly registration: NativeRegistration;
  readonly owner: CapabilityOwner;
  readonly native: NativeCapabilityPort;
  readonly database: ShellDatabase;
  readonly services: BrokerServices;
  readonly seen: RequestHistory;
  readonly pending: CapabilityReadAdmission;
  readonly resource: ReturnType<typeof createResourceBroker> | null;
  readonly watches: ReturnType<typeof createFileWatches>;
  readonly neighbor: ReturnType<typeof createNeighborCapability>;
  readonly probes: SystemProbes;
}
export interface CapabilityContext extends RequestContext { readonly type: string }
/** Returns the reply, or null to refuse without one. Every handler checks its own grant. */
export type CapabilityHandler = (context: CapabilityContext) => Promise<string | null>;
type Answer = (request: CapabilityRequest, context: RequestContext) => Promise<CapabilityReply>;
const rowOf = (context: RequestContext) => context.payload as Record<string, unknown>;
const authorAllowed = ({services, registration}: RequestContext) => (author: string) =>
  services.identityData?.allowsRelayAuthor?.(registration.user, author) ?? true;

/** Parses, checks the grant and claims the request once before it answers. Without an answer it only refuses. */
export async function readRequest(context: RequestContext, answer?: Answer): Promise<string | null> {
  const {payload, type, registration, services: {identityData}, seen, active, trace} = context;
  const keyForReply = () => type === 'identity.getPublicKey' && registration.domains.includes('identity')
    ? identityData?.publicKey?.(registration.user,registration.epoch) ?? '' : '';
  let request: CapabilityRequest;
  try { request = parseCapabilityRequest(payload); }
  catch (error) {
    const failure = (registration.domains.includes('count') && countFailure(payload,error instanceof CountRequestError ? error.code : 'invalid-filter')) || invalidRequestReply(payload, registration,keyForReply());
    trace?.requestFailed(type, !failure);
    return failure ? JSON.stringify(failure) : null;
  }
  if (!answer || !registration.domains.includes(request.type.split('.')[0]!)) { trace?.requestFailed(type, true); return null; }
  if (seen.claim(request.id, request.type)) {
    const failure = countFailure(request,'policy-denied') ?? refusedIdentityReply(request, keyForReply(), 'request already used or session limit reached') ?? commonFailure(request) ?? outboxReadFailure(request, 'policy denied') ?? queryFailure(request, 'request already used or session limit reached') ?? storageFailure(request, 'request already used or session limit reached');
    return failure ? JSON.stringify(failure) : null;
  }
  const result = await answer(request, context);
  active();
  // Relay reads already report their own outcome to the diagnostics.
  if (request.type !== 'relay.query' && ('error' in result || ('ok' in result && result.ok === false))) trace?.requestFailed(type);
  return JSON.stringify(result);
}

export const handleIdentity: CapabilityHandler = context => readRequest(context, (request, {services, registration, pending, active}) =>
  readIdentity(request as IdentityRequest, services.identityData, registration, pending, active));
export const handleStorage: CapabilityHandler = context => readRequest(context, (request, {database, registration, active}) =>
  operateStorage(database, registration, request, active));
export const handleCommon: CapabilityHandler = context => readRequest(context, (request, {registration, pending, active, token, services}) =>
  readCommonReply(request as CommonRequest, registration, pending, active,
    {queries: services.queries, identity: services.identityData, outbox: services.outbox, token}));
export const handleCount: CapabilityHandler = context => readRequest(context, (request, {services, pending, token, active}) =>
  readCountReply(request as CountRequest, services.queries?.count, pending, token, active));

export const handleOutbox: CapabilityHandler = async context => {
  if (context.type === 'outbox.close') {
    if (context.registration.domains.includes('outbox')) context.services.closeOutbox?.(context.payload);
    return null;
  }
  return readRequest(context, (request, {services, registration, pending, active, token}) =>
    readOutboxQuery(request as OutboxReadRequest, services.outbox, registration, pending, active, token, authorAllowed(context)));
};

export const handleRelay: CapabilityHandler = async context => {
  const {type, payload, registration, seen, pending, active, services, owner, trace} = context;
  if (type === 'relay.close') {
    if (registration.domains.includes('relay')) services.closeRelay?.(payload);
    return null;
  }
  if (type === DIRECT_QUERY) {
    return directQueryReply(rowOf(context), registration, seen, pending, active, services.queries, owner.directReceiver, services.identityData);
  }
  if (type === DIRECT_PREPARE) return directPrepareReply(rowOf(context), registration, seen, pending, active, owner.direct);
  return readRequest(context, async request => {
    const finish = trace?.relayQuery();
    const result = await readRelayQuery(request as RelayQueryRequest, services.queries, pending, active, authorAllowed(context));
    active();
    finish?.(!('error' in result));
    return result;
  });
};

export const handleLists: CapabilityHandler = async context => {
  const {type, registration, seen, pending, active, services: {bookmarks, recommendations}} = context;
  const granted = new Set(registration.domains);
  if (bookmarks && (type === BOOKMARK_PREPARE || type === BOOKMARK_SUPPORT_REQUEST) &&
      ['lists','identity','relay'].every(domain => granted.has(domain))) {
    return bookmarkReply(rowOf(context), type, registration, seen, pending, bookmarks, active);
  }
  if (type === LIST_PREPARE && granted.has('lists') && granted.has('relay') && recommendations) {
    return prepareList(rowOf(context), seen, pending, recommendations, active, allowsReviewedData(registration, 'lists'));
  }
  return readRequest(context);
};

export const handleCvm: CapabilityHandler = async context => {
  const {type, payload, registration, services: {queries}, seen, pending, active} = context;
  if (type !== CVM_DIRECTORY_READ) return readRequest(context);
  return registration.fixture === 'published' && registration.cvmProfile === CVM_DIRECTORY_PROFILE &&
    !registration.legacyReadOnly && queries ? cvmDirectoryReply(payload, queries, seen, pending, active) : null;
};

export const handleSystem: CapabilityHandler = async context => {
  const {type, registration, database, seen, active, probes, trace} = context;
  const result = await systemSnapshot(rowOf(context), registration, database, seen, active, probes);
  if (result && 'error' in result) trace?.requestFailed(type);
  return result ? JSON.stringify(result) : null;
};

export const handleNeighbor: CapabilityHandler = context => context.neighbor.dispatch(rowOf(context), context.type, context.active);

export const handleCatalog: CapabilityHandler = async context => {
  const {type, registration, seen, pending, active, owner, trace} = context;
  if (type !== 'catalog.get') return readRequest(context);
  return catalogReply(rowOf(context), registration.domains.includes('catalog'), registration.user,
    seen, pending, active, owner.readCatalog, trace ? reason => trace.requestFailed(type, reason === undefined, reason) : undefined);
};

export const handleFiles: CapabilityHandler = context => {
  const {type, token, registration, database, seen, watches, active, owner, native, trace} = context;
  return fileReply(database, registration, rowOf(context), type, seen, watches, active, owner.title, trace,
    native.pickDeviceFile ? () => native.pickDeviceFile!(token) : undefined);
};

export const handleResource: CapabilityHandler = async ({resource, payload, token, active}) =>
  (await resource?.dispatch(payload, {nativeToken: token, assertActive: active})) ?? null;
