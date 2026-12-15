import {NativeRequestRevoked} from './native-revocation.ts';
import {MAX_HTML_BYTES} from '../../src/napplets/artifact-limits.ts';
import {UPDATE_RESOURCE_CLIENT_MS, updateResourceMime} from '../../src/resources/resource-update.ts';
import { mapResourceItems } from '../../src/resources/bounded-map.ts';
import type { NappletMessage, HostOperationContext } from '@kehto/runtime';
import { parseResourceURL, parseResourceRequest, resourceFailure, RESOURCE_ERRORS, RESOURCE_LIMITS, ResourceError } from '../../src/resources/resource-contract.ts';
import { classifyResourceBytes } from '../../src/resources/resource-mime.ts';
type NativeResourceClient = { request(message: NappletMessage): Promise<NappletMessage>;
  resourceRequest?(message: NappletMessage, owner: string, assertActive?: () => void, timeoutMs?: number): Promise<NappletMessage> };
const requestResource = (native: NativeResourceClient, message: NappletMessage, owner: string, assertActive?: () => void, timeoutMs?: number) =>
  native.resourceRequest ? native.resourceRequest(message, owner, assertActive, timeoutMs) : native.request(message);

type Sender = HostOperationContext['send'];
type ResourceProjection = Readonly<{neighborGranted: boolean; legacyImage: boolean}>;
function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new ResourceError('decode-failed');
  return value as Record<string, unknown>;
}
function privateRequest(request: ReturnType<typeof parseResourceRequest>): boolean {
  const items = request.type === 'resource.bytes' ? [request] : request.type === 'resource.bytesMany' ? request.requests : [];
  return items.some(item=>!('error' in item) && privateURL(item.url));
}
function privateURL(url:string) {
  if (!url.startsWith('blossom:')) return false;
  try {const source=parseResourceURL(url);return source.scheme==='blossom' && Boolean(source.neighborhoods?.length);}
  catch {return false;}
}
function updateHash(descriptor:Record<string,unknown>, url:string, neighborGranted:boolean) {
  if(!Object.hasOwn(descriptor,'updateHash'))return undefined;
  const source=parseResourceURL(url);
  if(!neighborGranted || source.scheme!=='blossom' || !source.neighborhoods?.length || source.hash!==descriptor.updateHash)throw new ResourceError('decode-failed');
  return source.hash;
}
async function readResource(native: NativeResourceClient, descriptor: unknown, active: () => void, owner: string,
  url: string, {neighborGranted, legacyImage}: ResourceProjection): Promise<Readonly<{blob: string | Blob; mime: string}>> {
  const transfer = object(descriptor);
  const digest=updateHash(transfer,url,neighborGranted);
  if (Object.keys(transfer).length !== (digest?4:3) || typeof transfer.handle !== 'string' ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(transfer.handle) ||
    !Number.isSafeInteger(transfer.length) || (transfer.length as number) < 0 || (transfer.length as number) > (digest?MAX_HTML_BYTES:RESOURCE_LIMITS.fileBytes) ||
    typeof transfer.mime !== 'string' || transfer.mime.length > 64) throw new ResourceError('decode-failed');
  active();
  const bytes = new Uint8Array(transfer.length as number);
  const chunks: string[] | undefined = legacyImage ? undefined : [];
  for (let offset = 0; offset < bytes.length;) {
    active();
    const response = object(await requestResource(native, { type: 'resource.__chunk', id: crypto.randomUUID(), handle: transfer.handle, offset } as NappletMessage, owner, active));
    active();
    if (neighborGranted && privateURL(url) && response.error==='revoked') throw new ResourceError('revoked');
    const raw = response.base64;
    if (Object.keys(response).length !== 3 || typeof raw !== 'string' || raw.length > Math.ceil(RESOURCE_LIMITS.chunkBytes / 3) * 4 ||
      raw.length % 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(raw)) throw new ResourceError('decode-failed');
    const decoded = atob(raw);
    if (btoa(decoded) !== raw || decoded.length !== Math.min(RESOURCE_LIMITS.chunkBytes, bytes.length - offset)) throw new ResourceError('decode-failed');
    for (let index = 0; index < decoded.length; index++) bytes[offset + index] = decoded.charCodeAt(index);
    chunks?.push(decoded);
    offset += decoded.length;
  }
  active();
  if(digest){
    const sha=new Uint8Array(await crypto.subtle.digest('SHA-256',bytes));active();
    if(Array.from(sha,byte=>byte.toString(16).padStart(2,'0')).join('')!==digest)throw new ResourceError('decode-failed');
  }
  if ((digest?updateResourceMime(bytes):classifyResourceBytes(bytes, !legacyImage && /^https:/i.test(url))) !== transfer.mime) throw new ResourceError('decode-failed');
  // Legacy image delivery uses its own private port and transfers a Blob directly.
  const blob = chunks ? btoa(chunks.join('')) : new Blob([bytes], {type: transfer.mime});
  return {blob, mime: transfer.mime};
}
async function project(native: NativeResourceClient, request: ReturnType<typeof parseResourceRequest>, response: unknown,
  active: () => void, projection: ResourceProjection): Promise<Readonly<Record<string, unknown> & {type: string}>> {
  const {neighborGranted} = projection;
  const result = object(response);
  if (typeof result.type !== 'string' || result.id !== request.id) throw new ResourceError('decode-failed');
  if (result.type === request.type + '.error') {
    if (Object.keys(result).length !== 3 || !(RESOURCE_ERRORS.includes(result.error as never) ||
        result.error==='revoked' && neighborGranted && privateRequest(request))) throw new ResourceError('decode-failed');
    return { ...result, type: result.type };
  }
  if (request.type === 'resource.bytes') {
    if (Object.keys(result).length !== 3) throw new ResourceError('decode-failed');
    const resource = await readResource(native, result.transfer, active, request.id, request.url, projection);
    return {type:result.type, id:request.id, ...resource};
  }
  if (request.type === 'resource.bytesMany') {
    if (Object.keys(result).length !== 3 || !Array.isArray(result.items) || result.items.length !== request.requests.length) throw new ResourceError('decode-failed');
    let total=0,ordinaryBytes=0;
    const descriptors = result.items.map((value, index) => {
      const item = object(value);
      if (Object.keys(item).length !== 3 || item.url !== request.requests[index]?.url) throw new ResourceError('decode-failed');
      if (item.ok === false && (RESOURCE_ERRORS.includes(item.error as never) ||
          item.error==='revoked' && neighborGranted && privateURL(item.url as string))) return item;
      if (item.ok !== true) throw new ResourceError('decode-failed');
      const descriptor = object(item.transfer);
      const hash=updateHash(descriptor,item.url as string,neighborGranted),length=descriptor.length as number;
      if(!hash)ordinaryBytes+=length;
      if (!Number.isSafeInteger(length) || length<0 || ordinaryBytes>RESOURCE_LIMITS.fileBytes || length>MAX_HTML_BYTES-total) throw new ResourceError('too-large');
      total += descriptor.length as number; return item;
    });
    const items = await mapResourceItems(descriptors, async item => {
      active();
      if (item.ok === false) return {url:item.url,ok:false,error:item.error};
      try {
        const resource = await readResource(native, item.transfer, active, request.id, item.url as string, projection);
        return {url:item.url, ok:true, ...resource};
      } catch (error) {
        active();
        return {url:item.url, ok:false, error:error instanceof ResourceError ? error.code : 'network-error'};
      }
    });
    return { type: result.type, id: request.id, items };
  }
  return { ...result, type: result.type };
}
/** Runs only in the trusted top document. Private descriptors and chunk verbs never reach the guest. */
export function createResourceAdapter(native: NativeResourceClient, captureRecipient: () => () => boolean,
  {neighborGranted = false, legacyImage = false}: Partial<ResourceProjection> = {}) {
  const projection = {neighborGranted, legacyImage};
  const pending = new Map<string, { cancelled: boolean }>();
  const cancelNative = (id: string): void => { void requestResource(native, { type: 'resource.cancel', id } as NappletMessage, id).catch(() => {}); };
  return async ({ message, send }: { message: NappletMessage | (Record<string, unknown> & {type: string}); send: Sender }): Promise<void> => {
    const live = captureRecipient();
    let request: ReturnType<typeof parseResourceRequest>;
    try { request = parseResourceRequest(message); }
    catch (error) {
      const failure = resourceFailure(message, error instanceof ResourceError ? error.code : 'invalid-request');
      if (live() && failure) send(failure); return;
    }
    if (request.type === 'resource.cancel') {
      const work = pending.get(request.id);
      if (work && !work.cancelled) {
        work.cancelled = true;
        cancelNative(request.id);
      }
      return;
    }
    if (pending.has(request.id) || pending.size >= 4) { send(resourceFailure(request, 'quota-exceeded')!); return; }
    const work = { cancelled: false }; pending.set(request.id, work);
    const active = (): void => { if (work.cancelled || !live()) throw new ResourceError('timeout'); };
    try {
      active();
      const wait = neighborGranted && privateRequest(request) ? UPDATE_RESOURCE_CLIENT_MS : undefined;
      const receipt = await requestResource(native, message as NappletMessage, request.id, active, wait);
      const response = await project(native, request, receipt, active, projection);
      active(); send(response);
    } catch (error) {
      if (!work.cancelled) cancelNative(request.id);
      const code=error instanceof ResourceError ? error.code :
        error instanceof NativeRequestRevoked && neighborGranted && privateRequest(request) ? 'revoked' : 'network-error';
      if (!work.cancelled && live()) send(resourceFailure(request,code)!);
    } finally { if (pending.get(request.id) === work) pending.delete(request.id); }
  };
}
