import {captureLegacyReadOnly, type LegacyReadOnlyContext} from '../napplets/legacy-read-only.ts';
import {captureRootIdentity,captureSnapshotIdentity,type RootIdentity,type SnapshotIdentity} from '../napplets/published-identity.ts';
import {captureAppDataContext,type AppDataContext} from '../app-data/app-data-context.ts';
import { parseOutboxRead, type OutboxReadRequest } from '../outbox/query-contract.ts';
import {COMMON_OPERATIONS,parseCommonRequest,type CommonOperation,type CommonRequest} from '../common/common-contract.ts';
import { identifier, publicKey, revision, text, utf8Bytes } from '../storage/codec.ts';
import { parseRelayQuery, type RelayQueryRequest } from '../network/relay-query-contract.ts';
import { parseCountRequest, type CountRequest } from '../count/count-contract.ts';
import { LIMITS, type Scope } from '../storage/ports.ts';

import {REVIEWED_DATA_ACCESS, REVIEWED_DATA_DOMAINS} from './reviewed-data-access.ts';
import {isCvmProfile, type CvmProfile} from '../cvm/cvm-profile.ts';

export const CAPABILITY_LIMITS = Object.freeze({ messageBytes: 2 * 1024 * 1024, sessionRequests: 1024 });
export const SUPPORTED_CAPABILITY_DOMAINS = Object.freeze(['identity', 'storage', 'theme', 'relay', 'resource', 'upload', 'link', 'intent', 'inc', 'notify', 'config', 'outbox', 'keys', 'media', 'common', 'cvm', 'lists', 'fs', 'gamepad', 'neighbor', 'count', 'catalog', 'system']);
// Published and bundled admission use the same reviewed domain set; operations still enforce grants.
const NATIVE_CAPABILITY_DOMAINS = SUPPORTED_CAPABILITY_DOMAINS;
export const IDENTITY_OPERATIONS = ['identity.getPublicKey', 'identity.getRelays', 'identity.getProfile',
  'identity.getFollows', 'identity.getMutes', 'identity.getBlocked', 'identity.getList',
  'identity.getZaps', 'identity.getBadges'] as const;
export const STORAGE_OPERATIONS = ['storage.get', 'storage.set', 'storage.remove', 'storage.keys'] as const;
export const DEFERRED_IDENTITY_OPERATIONS: readonly string[] = Object.freeze([
  'identity.getPublicKey', 'identity.getProfile', 'identity.getRelays', 'identity.getFollows', 'identity.getBadges',
]);
export function canDeferCapability(type: string): boolean {
  return DEFERRED_IDENTITY_OPERATIONS.includes(type) || type === 'relay.query' || type === 'count.query' ||
    type === 'common.getProfile' || type === 'common.follows' ||
    type === 'outbox.query' || type === 'outbox.getEvent' || type === 'outbox.resolveRelays' ||
    STORAGE_OPERATIONS.some(operation => operation === type);
}
export const PRIVATE_BOOKMARK_LIST = 'bookmarks.private.v1';
export type IdentityOperation = typeof IDENTITY_OPERATIONS[number];
export type StorageOperation = typeof STORAGE_OPERATIONS[number];
export type CapabilityOperation = IdentityOperation | StorageOperation | CommonOperation | 'count.query' | 'relay.query' | 'outbox.query' | 'outbox.getEvent' | 'outbox.resolveRelays';
export interface NativeRegistration {
  readonly sessionId: string; readonly generation: string; readonly epoch: number;
  readonly user: string; readonly publisher: string; readonly appId: string;
  readonly version: string; readonly instanceId: string;
  readonly root?: RootIdentity; readonly snapshot?: SnapshotIdentity;
  readonly dataAccessProfile?: typeof REVIEWED_DATA_ACCESS;
  readonly fixture: string; readonly domains: readonly string[]; readonly appData?: AppDataContext; readonly legacyReadOnly?: LegacyReadOnlyContext; readonly commonProfile?: 'social-v1'; readonly cvmProfile?: CvmProfile; readonly mediaProfile?: 'finite-live-mp3-v1' | 'owners-foreground-v1' | 'owners-progressive-audio-v1' | 'owners-background-audio-v1'; readonly fsProfile?: 'documents-tree-v1'; readonly resourceProfile?: 'hashtree-read-v1';
}
export type CapabilityRequest = CountRequest | CommonRequest | OutboxReadRequest | RelayQueryRequest | Readonly<{ type: IdentityOperation; id: string; listType?: string; visibility?: "private" }>
  | Readonly<{ type: StorageOperation; id: string; key?: string; value?: string; scope: Scope }>;
export type CapabilityReply = Readonly<Record<string, unknown> & { type: string; id: string }>;
export class CapabilityRequestError extends Error {
  constructor() { super('Invalid capability request'); this.name = 'CapabilityRequestError'; }
}
function invalid(): never { throw new CapabilityRequestError(); }
function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.getPrototypeOf(value) !== Object.prototype) return invalid();
  const descriptors = Object.getOwnPropertyDescriptors(value);
  if (Reflect.ownKeys(value).length !== Object.keys(descriptors).length ||
      Object.values(descriptors).some(field => !Object.prototype.hasOwnProperty.call(field, 'value'))) return invalid();
  return value as Record<string, unknown>;
}
function fields(value: Record<string, unknown>, required: readonly string[], optional: readonly string[] = []): void {
  const allowed = new Set([...required, ...optional]);
  if (required.some(key => !Object.prototype.hasOwnProperty.call(value, key)) || Object.keys(value).some(key => !allowed.has(key))) invalid();
}
export function decodeNativeRegistration(value: unknown): NativeRegistration {
  const data = record(value);
  fields(data, ['sessionId', 'generation', 'epoch', 'user', 'publisher', 'appId', 'version', 'instanceId', 'fixture', 'domains'],['dataAccessProfile','fsProfile','root','snapshot','commonProfile','cvmProfile','mediaProfile','resourceProfile','appData','legacyReadOnly']);
  const appId=text(data.appId,1024), snapshot=captureSnapshotIdentity(data.snapshot,appId);
  const root = captureRootIdentity(data.root,appId,data.publisher);
  if ((snapshot || root) && (data.fixture !== 'published' || Object.prototype.hasOwnProperty.call(data,'appData') || Object.prototype.hasOwnProperty.call(data,'legacyReadOnly'))) return invalid();
  if (!Array.isArray(data.domains) || data.domains.length > NATIVE_CAPABILITY_DOMAINS.length ||
      data.domains.some(domain => !NATIVE_CAPABILITY_DOMAINS.includes(domain)) || new Set(data.domains).size !== data.domains.length ||
      data.domains.includes('neighbor') && data.fixture !== 'published' ||
      data.domains.includes('lists') && !data.domains.includes('relay')) return invalid();
  const domains = data.domains as string[];
  const reviewedData = Object.prototype.hasOwnProperty.call(data, 'dataAccessProfile');
  if (reviewedData && (data.dataAccessProfile !== REVIEWED_DATA_ACCESS || data.fixture !== 'published' ||
      !REVIEWED_DATA_DOMAINS.some(domain => domains.includes(domain)))) return invalid();
  if(Object.prototype.hasOwnProperty.call(data,'commonProfile')&&(data.commonProfile!=='social-v1'||data.fixture!=='published'||!data.domains.includes('common')||!data.domains.includes('identity')||!data.domains.some(d=>d==='relay'||d==='outbox')))return invalid();
  const cvmProfile = isCvmProfile(data.cvmProfile) ? data.cvmProfile : undefined;
  if (Object.prototype.hasOwnProperty.call(data, 'cvmProfile') && (!cvmProfile || data.fixture !== 'published' || !data.domains.includes('cvm'))) return invalid();
  const appData=Object.prototype.hasOwnProperty.call(data,'appData')?captureAppDataContext(data.appData,{publisher:publicKey(data.publisher),appId:text(data.appId,1024),fixture:identifier(data.fixture),domains:data.domains as string[]}):null;
  const legacy = data.legacyReadOnly;
  if (legacy !== undefined && data.fixture !== 'published') return invalid();
  const legacyReadOnly = legacy === undefined ? undefined : captureLegacyReadOnly(legacy, {
    publisher: publicKey(data.publisher), appId: text(data.appId, 1024), version: publicKey(data.version),
    eventId: publicKey(record(legacy).eventId), htmlHash: publicKey(record(legacy).htmlHash),
  }, data.domains as string[]);
  const tree = Object.prototype.hasOwnProperty.call(data,'fsProfile');
  if (tree && (data.fsProfile !== 'documents-tree-v1' || data.fixture !== 'published' || !data.domains.includes('fs'))) return invalid();
  const hashtree=Object.prototype.hasOwnProperty.call(data,'resourceProfile');
  if(hashtree && (data.resourceProfile !== 'hashtree-read-v1' || !['published','resource-lab'].includes(String(data.fixture)) || !data.domains.includes('resource'))) return invalid();
  const liveMedia=Object.prototype.hasOwnProperty.call(data,'mediaProfile');
  if(liveMedia&&(data.mediaProfile!=='finite-live-mp3-v1'&&data.mediaProfile!=='owners-foreground-v1'&&data.mediaProfile!=='owners-progressive-audio-v1'&&data.mediaProfile!=='owners-background-audio-v1'||data.fixture!=='published'||!data.domains.includes('media')))return invalid();
  return Object.freeze({ ...(reviewedData ? {dataAccessProfile: REVIEWED_DATA_ACCESS} : {}), ...(tree ? {fsProfile:'documents-tree-v1' as const} : {}), ...(hashtree?{resourceProfile:'hashtree-read-v1' as const}:{}),...(root?{root}:{}),...(snapshot?{snapshot}:{}),...(legacyReadOnly?{legacyReadOnly}:{}),...(appData?{appData}:{}),...(liveMedia?{mediaProfile:data.mediaProfile as 'finite-live-mp3-v1' | 'owners-foreground-v1' | 'owners-progressive-audio-v1' | 'owners-background-audio-v1'}:{}),sessionId: identifier(data.sessionId), generation: identifier(data.generation),
    epoch: revision(data.epoch), user: publicKey(data.user), publisher: publicKey(data.publisher),
    appId, version: publicKey(data.version), instanceId: identifier(data.instanceId),
    fixture: identifier(data.fixture), ...(cvmProfile ? {cvmProfile} : {}), ...(data.commonProfile==='social-v1'?{commonProfile:'social-v1' as const}:{}), domains: Object.freeze([...data.domains].sort()) });
}
export function parseCapabilityRequest(value: unknown): CapabilityRequest {
  const data = record(value);
  if (COMMON_OPERATIONS.includes(data.type as CommonOperation)) return parseCommonRequest(data);
  if (data.type === 'count.query') return parseCountRequest(data);
  if (data.type === 'relay.query') return parseRelayQuery(data);
  if (['outbox.query','outbox.getEvent','outbox.resolveRelays'].includes(data.type as string)) return parseOutboxRead(data);
  const id = text(data.id, 128);
  const type = data.type;
  if (IDENTITY_OPERATIONS.includes(type as IdentityOperation)) {
    if (type === 'identity.getList') {
      fields(data, ['type', 'id', 'listType'], ['visibility']);
      const listType = text(data.listType, 256, true);
      if (Object.hasOwn(data, 'visibility') && (listType !== 'bookmarks' || data.visibility !== 'private')) invalid();
      if (listType === PRIVATE_BOOKMARK_LIST || data.visibility === 'private') {
        return Object.freeze({type, id, listType: 'bookmarks', visibility: 'private' as const});
      }
      return Object.freeze({type, id, listType});
    }
    fields(data, ['type', 'id']);
    return Object.freeze({type: type as IdentityOperation, id});
  }
  if (!STORAGE_OPERATIONS.includes(type as StorageOperation)) return invalid();
  const required = type === 'storage.keys' ? ['type', 'id'] : type === 'storage.set' ? ['type', 'id', 'key', 'value'] : ['type', 'id', 'key'];
  fields(data, required, ['scope']);
  if (Object.prototype.hasOwnProperty.call(data, 'scope') && data.scope !== 'shared' && data.scope !== 'instance') return invalid();
  return Object.freeze({ type: type as StorageOperation, id, scope: data.scope === 'instance' ? 'instance' : 'shared',
    ...(type === 'storage.keys' ? {} : { key: text(data.key, LIMITS.keyBytes, true) }),
    ...(type === 'storage.set' ? { value: text(data.value, LIMITS.valueBytes, true) } : {}) });
}
export function decodeNativeRequest(raw: string): { registration: NativeRegistration; request: unknown } {
  if (typeof raw !== 'string' || utf8Bytes(raw) > CAPABILITY_LIMITS.messageBytes) return invalid();
  const data = record(JSON.parse(raw));
  fields(data, ['registration', 'request']);
  if (typeof data.request !== 'string') return invalid();
  return { registration: decodeNativeRegistration(data.registration), request: JSON.parse(data.request) };
}
export function storageFailure(value: unknown, error: string): CapabilityReply | null {
  try {
    const data = record(value);
    if (!STORAGE_OPERATIONS.includes(data.type as StorageOperation)) return null;
    return Object.freeze({ type: `${data.type}.result`, id: text(data.id, 128), error });
  } catch { return null; }
}
export function queryFailure(value: unknown, error: string): CapabilityReply | null {
  try {
    const data = record(value);
    if (data.type !== 'relay.query') return null;
    return Object.freeze({ type: 'relay.query.result', id: text(data.id, 128), error });
  } catch { return null; }
}
export function identityResult(request: CapabilityRequest, user: string): CapabilityReply {
  const base = { type: `${request.type}.result`, id: request.id };
  switch (request.type) {
    case 'identity.getPublicKey': return Object.freeze({ ...base, pubkey: user });
    case 'identity.getRelays': return Object.freeze({ ...base, relays: {} });
    case 'identity.getProfile': return Object.freeze({ ...base, profile: null });
    case 'identity.getList': return Object.freeze({ ...base, entries: [] });
    case 'identity.getZaps': return Object.freeze({ ...base, zaps: [] });
    case 'identity.getBadges': return Object.freeze({ ...base, badges: [] });
    case 'identity.getFollows': case 'identity.getMutes': case 'identity.getBlocked': return Object.freeze({ ...base, pubkeys: [] });
    default: return invalid();
  }
}

export function refusedIdentityReply(value: unknown, user: string, error: string): CapabilityReply | null {
  try {
    const data = record(value);
    const type = IDENTITY_OPERATIONS.find(operation => operation === data.type);
    if (!type) return null;
    const request = { type, id: text(data.id, 128) };
    return type === 'identity.getPublicKey' ? identityResult(request, user) : identityFailure(request, error);
  } catch { return null; }
}

/** Failed identity reads keep their required empty primary fields; public key has no error result. */
export function identityFailure(request: CapabilityRequest, error: string): CapabilityReply {
  if (request.type === 'identity.getPublicKey' || !request.type.startsWith('identity.')) return invalid();
  return Object.freeze({ ...identityResult(request, ''), error });
}
