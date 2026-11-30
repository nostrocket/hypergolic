import {NativeRequestRevoked} from './native-revocation.ts';
import {encryptedEvent} from '../../src/security/encrypted-event';
import {RequestHistory} from '../../src/runtime/request-history';
import {createMeshNative, type NativeMeshContext} from './mesh-native.ts';
import {createCvmNative} from './cvm-native';
import {createResourceAdmission} from './native-resource-admission';
import {mediaEvent, type MediaEvent, type MediaRequest} from './media-wire';
import {canDeferCapability, parseCapabilityRequest} from '../../src/runtime/capability-protocol';
import {parseOutboxSubscribe,parseOutboxClose} from '../../src/outbox/subscription-contract';
import {normalizeRelayUrl} from '../../src/network/relay-settings';
import {captureConfigPush, captureConfigReply, type ConfigMessage} from '../../src/presentation/config-contract';
import { captureNotifyPush, captureNotifyReply, type NotifyMessage } from '../../src/presentation/notify-contract';
import { captureRoutingPush, captureRoutingReply } from './routing-adapter';
import type { RoutingMessage } from '../../src/routing/routing-contract';
import { type UploadRail, captureUploadResult } from '../../src/uploads/upload-contract';
import { parseRelaySubscribe, parseRelayClose, SUBSCRIPTION_LIMITS } from '../../src/network/relay-subscription-contract';
import { verifyQueryEvent } from '../../src/network/relay-query-contract';
import type { QueryFilter } from '../../src/network/relay-query-contract';
import type { NappletMessage } from '@kehto/runtime';

export interface NativeHost {
  postMessage(message: string): void;
  addEventListener?(type: 'message', listener: (event: { data: unknown }) => void): void;
  removeEventListener?(type: 'message', listener: (event: { data: unknown }) => void): void;
}
const maxBytes = 2 * 1024 * 1024;
const ordinaryTimeoutMs = 27_000;
const scopedStartTimeoutMs = 4_000;
function deferredRequest(message: NappletMessage): boolean {
  if (!canDeferCapability(message.type)) return false;
  try {parseCapabilityRequest(message); return true;} catch {return false;}
}
type StreamState={legacy?:true;domain:'relay'|'outbox';subId:string; filters:readonly QueryFilter[]; timer:number; delivery:number; eose:boolean; controlRevision:number; deliver:(message:NappletMessage)=>void};
type StreamRequest = ReturnType<typeof parseRelaySubscribe> | ReturnType<typeof parseOutboxSubscribe>;
type WaitingStream = Readonly<{request:StreamRequest;deliver:StreamState['deliver'];expiresAt:number;timer:number}>;
type StreamEnvelope={sequence:number;delivery:number;response:unknown};
type NativeClientOptions = Readonly<{ requestTimeoutsMs?: Readonly<Record<string, number>>; onIdentity?: (pubkey: string) => void; onRouting?: (message: NappletMessage, acknowledge: () => void) => void; onMedia?: (message: MediaEvent) => void; onCvm?: (message:unknown)=>void; mesh?: NativeMeshContext }>;
function receiveStream(envelope:StreamEnvelope,streams:Map<number,StreamState>,stopStream:(counter:number,notify:boolean)=>void,acknowledge:(envelope:StreamEnvelope)=>void, released:()=>void):void {
  const stream=streams.get(envelope.sequence);if(!stream)return;
  try {
    if(!Number.isSafeInteger(envelope.delivery)||envelope.delivery!==stream.delivery+1)throw new Error('Stream delivery mismatch');
    stream.delivery=envelope.delivery;
    if(typeof envelope.response!=='string'||new TextEncoder().encode(envelope.response).length>66*1024)throw new Error('Stream denied');
    const message=JSON.parse(envelope.response);
    if(!message||message.subId!==stream.subId)throw new Error('Stream mismatch');
    if(message.type===stream.domain+'.event') {
      const fields=new Set(['event',...(stream.domain==='outbox'?['sidecar']:[])]);
      // Aggregate EOSE cannot identify the phase of a single peer, especially after reconnect.
      const live = stream.domain === 'relay' && message.live === true && stream.filters.some(filter => filter.limit === 0);
      if(Object.keys(message).length!==(live?4:3)||!message.result||Object.keys(message.result).some(key=>!fields.has(key))||!('event' in message.result))throw new Error('Invalid stream event');
      const filters = stream.domain==='outbox'?stream.filters.map(filter=>({...filter,limit:32})):stream.filters;
      const event=verifyQueryEvent(message.result.event,filters,live?'live':'stored');
      let sidecar:Readonly<{relayHints:readonly string[]}>|undefined;
      if(message.result.sidecar!==undefined){
        const value=message.result.sidecar;
        if(!value||Object.keys(value).length!==1||!Array.isArray(value.relayHints)||value.relayHints.length>16||new Set(value.relayHints).size!==value.relayHints.length)throw new Error('Invalid relay hints');
        sidecar=Object.freeze({relayHints:Object.freeze(value.relayHints.map(normalizeRelayUrl))});
      }
      if (!encryptedEvent(event.kind, event.content)) stream.deliver({type:stream.domain+'.event',subId:stream.subId,result:{event,...(sidecar?{sidecar}:{})}} as NappletMessage);
    }else if(message.type==='relay.eose'&&Object.keys(message).length===2) {
      window.clearTimeout(stream.timer);stream.eose=true;if(stream.domain==='relay')stream.deliver(message);
    }else if(message.type===stream.domain+'.closed'&&Object.keys(message).every(key=>['type','subId','reason'].includes(key))&&
      (message.reason===undefined||typeof message.reason==='string'&&message.reason.length<=256)) {
      streams.delete(envelope.sequence);window.clearTimeout(stream.timer);stream.eose=true;
      try { stream.deliver(message); }
      finally {
        acknowledge(envelope);
        released();
      }
      return;
    }else throw new Error('Invalid stream lifecycle');
    acknowledge(envelope);
  }catch{stopStream(envelope.sequence,true);}
}
type ControlEnvelope={type:string;sessionId:string;sequence:number;active:boolean;revision:number};
function receiveControl(envelope:ControlEnvelope,generation:string,streams:Map<number,StreamState>,stopStream:(counter:number,notify:boolean)=>void):boolean {
      if(envelope?.type==='capability.stream-control'&&Object.keys(envelope).length===5&&envelope.sessionId===generation&&typeof envelope.active==='boolean'&&Number.isSafeInteger(envelope.revision)&&envelope.revision>=0) {
        const stream=streams.get(envelope.sequence);if(!stream||envelope.revision<=stream.controlRevision)return true;
        stream.controlRevision=envelope.revision;window.clearTimeout(stream.timer);
        if(envelope.active&&!stream.eose)stream.timer=window.setTimeout(()=>stopStream(envelope.sequence,true),ordinaryTimeoutMs);
        return true;
      }
  return false;
}
/** Internal native revocation: settle transport bookkeeping without a guest receipt. */
export {NativeRequestRevoked} from './native-revocation.ts';
const socialApprovals = new Set(['common.follow', 'common.unfollow', 'common.react', 'common.report']);
function usesNativeApproval(type: string): boolean {
  return type === 'relay.publish' || type === 'outbox.publish' || socialApprovals.has(type);
}

// The native approval authority holds its own four requests per document.
// All receipts still share generation, sequence, timeout and teardown checks.
function ordinaryReceiptCount(pending: ReadonlyMap<number, PendingRequest>): number {
  let ordinary = 0;
  for (const request of pending.values()) if (!usesNativeApproval(request.type)) ordinary++;
  return ordinary;
}

function uncertainWrite(type: string, id: string): {type:string; id:string; error:string; ok?:false} | null {
  if (type === 'storage.set' || type === 'storage.remove') return {type:type + '.result', id, error:'storage result uncertain'};
  if (usesNativeApproval(type)) {
    const common = socialApprovals.has(type);
    return {type:type + '.result', id, ok:false, error:common ? 'publication-result-unknown' : 'publication result unknown'};
  }
  return null;
}
type PendingRequest={type:string;id:string;timer:number;resolve:(message:NappletMessage)=>void;reject:(reason?: Error)=>void};
function receiveOrdinary(envelope:{sequence:number;response:unknown},pending:Map<number,PendingRequest>,released:()=>void):void {
  const request = pending.get(envelope.sequence);
  if (!request) return;
  try {
    // A native registration may disappear during the initial read or a later poll.
    if (envelope.response === null && ['neighbor.subscribe','neighbor.poll','neighbor.outboxRead',
      'neighbor.outboxStart','neighbor.outboxPoll'].includes(request.type)) {
      const receipt = {type:request.type+'.result',id:request.id,error:'revoked'};
      request.resolve(receipt);
      return;
    }
    if (envelope.response===null && ['resource.__chunk','resource.bytes','resource.bytesMany'].includes(request.type)) {
      throw new NativeRequestRevoked('Native resource delivery revoked');
    }
    if ((request.type === 'link.open' || request.type === 'routing.call') && envelope.response === null) throw new NativeRequestRevoked('Native request revoked');
    if (typeof envelope.response !== 'string') throw new Error('Native request denied');
    const response = JSON.parse(envelope.response);
    if (!response || (response.type !== request.type + '.result' && !((request.type.startsWith('resource.') || request.type.startsWith('legacy.image.')) && response.type === request.type + '.error')) || response.id !== request.id) throw new Error('Native response mismatch');
    request.resolve(response);
  } catch (error) {
    const receipt = uncertainWrite(request.type, request.id);
    if (receipt && !(error instanceof NativeRequestRevoked)) request.resolve(receipt);
    else request.reject(error instanceof NativeRequestRevoked ? error : undefined);
  }
  finally { pending.delete(envelope.sequence); window.clearTimeout(request.timer); released(); }
}
// A seal may wait for a ten-minute review followed by one minute of transfer.
const uploadListenerLifetimeMs = 11 * 60_000 + 5_000;
type UploadState = {expiry: number; uploadId: string; rail:UploadRail|undefined; delivery: number; bytesSent: number; onStatus(message: NappletMessage): void};
function releaseUpload(uploads: Map<number, UploadState>, sequence: number): void {
  const listener = uploads.get(sequence);
  if (listener) window.clearTimeout(listener.expiry);
  uploads.delete(sequence);
}

interface NativeReceiveState {generation: string; pending: Map<number, PendingRequest>; streams: Map<number, StreamState>; uploads: Map<number, UploadState>;
  stopStream(counter: number, notify: boolean): void; acknowledge(envelope: StreamEnvelope): void; released():void; requestReleased():void; routing(raw: unknown): boolean; media: NativeClientOptions['onMedia']; identity: NativeClientOptions['onIdentity']}
function receiveNative(raw: unknown, state: NativeReceiveState): void {
  const {generation, pending, streams, uploads, stopStream, acknowledge, released} = state;
    if (typeof raw !== 'string' || new TextEncoder().encode(raw).length > maxBytes) return;
    try {
      const envelope = JSON.parse(raw);
      if (envelope?.type === 'identity.snapshot') {
        if (envelope.sessionId === generation && Object.keys(envelope).length === 3 &&
            typeof envelope.pubkey === 'string' && (envelope.pubkey === '' || /^[0-9a-f]{64}$/.test(envelope.pubkey))) {
          state.identity?.(envelope.pubkey);
        }
        return;
      }
      if (envelope?.type === 'media.event') {
        const message = raw.length <= 4096 && envelope.sessionId === generation && Object.keys(envelope).length === 3 && mediaEvent(envelope.message);
        if (message) state.media?.(message);
        return;
      }
      if(state.routing(envelope))return;
      if(receiveControl(envelope,generation,streams,stopStream))return;
      if (envelope?.type === 'capability.upload' && Object.keys(envelope).length === 5 && envelope.sessionId === generation) {
        const upload = uploads.get(envelope.sequence);
        if (!upload || !Number.isSafeInteger(envelope.delivery) || envelope.delivery <= upload.delivery ||
          typeof envelope.response !== 'string' || new TextEncoder().encode(envelope.response).length > 32 * 1024) return;
        const message = JSON.parse(envelope.response);
        if (!message || Object.keys(message).length !== 2 || message.type !== 'upload.status.changed') return;
        const status = captureUploadResult(message.status, upload.uploadId,upload.rail);
        const terminal = ['complete', 'failed', 'cancelled'].includes(status.status);
        if (!terminal && envelope.delivery !== upload.delivery + 1) return;
        if (status.bytesSent !== undefined && status.bytesSent < upload.bytesSent) return;
        upload.delivery = envelope.delivery; upload.bytesSent = status.bytesSent ?? upload.bytesSent;
        if (terminal) releaseUpload(uploads, envelope.sequence);
        upload.onStatus({type: 'upload.status.changed', status} as NappletMessage); return;
      }
      if (!envelope || Object.keys(envelope).length !== (envelope.type==='capability.stream'?5:4) || !['capability.result','capability.stream'].includes(envelope.type) ||
          envelope.sessionId !== generation || !Number.isSafeInteger(envelope.sequence)) return;
      if(envelope.type==='capability.stream') {
        receiveStream(envelope,streams,stopStream,acknowledge,released);
        return;
      }
      receiveOrdinary(envelope,pending,state.requestReleased);
    } catch { /* An invalid native response has no destination or authority. */ }
}

function createRoutingReceiver(generation: string, deliver: NativeClientOptions['onRouting'], acknowledge: (delivery: number) => void): (value: unknown) => boolean {
  let routingDelivery = 0;
  const routing = (value: unknown): boolean => {
    const envelope = value as {type?: unknown; sessionId?: unknown; delivery?: unknown; response?: unknown};
    if (envelope?.type !== 'routing.event') return false;
    if (Object.keys(envelope).length !== 4 || envelope.sessionId !== generation || !Number.isSafeInteger(envelope.delivery) || (envelope.delivery as number) <= routingDelivery || typeof envelope.response !== 'string' || new TextEncoder().encode(envelope.response).length > 36 * 1024) return true;
    try {
      const raw = JSON.parse(envelope.response);
      const message = typeof raw?.type === 'string' && raw.type.startsWith('notify.') ? captureNotifyPush(raw) : typeof raw?.type === 'string' && raw.type.startsWith('config.') ? captureConfigPush(raw) : captureRoutingPush(raw);
      const sequence = envelope.delivery as number;
      routingDelivery = sequence;
      const confirm = () => acknowledge(sequence);
      deliver?.(message, confirm);
      if (message.type !== 'intent.deliver') confirm();
    } catch { /* An invalid event never enters the SDK. */ }
    return true;
  };
  return routing;
}

type NativeUploadRequest = Readonly<{uploadId: string; rail?:UploadRail; onStatus(message: NappletMessage): void}>;
function enqueueRequest(native: NativeHost, pending: Map<number, PendingRequest>, uploads: Map<number, UploadState>, released: () => void,
  request: Readonly<{counter: number; encoded: string; id: string; type: string; timeoutMs: number; upload?: NativeUploadRequest}>): Promise<NappletMessage> {
  const {counter, encoded, id, type, timeoutMs, upload} = request;
      return new Promise((resolve, rejectPromise) => {
        const reject = (reason?: Error): void => { releaseUpload(uploads, counter); rejectPromise(reason ?? new Error('Native capability unavailable')); };
        if (upload) uploads.set(counter, {
          expiry: window.setTimeout(() => releaseUpload(uploads, counter), uploadListenerLifetimeMs),
          uploadId: upload.uploadId, rail:upload.rail, delivery: 0, bytesSent: 0, onStatus: upload.onStatus,
        });
        const timer = window.setTimeout(() => {
          pending.delete(counter);
          const receipt = uncertainWrite(type, id);
          if (receipt) resolve(receipt); else reject();
          released();
        }, timeoutMs);
        pending.set(counter, { type, id, timer, resolve: response => {
          if (upload) {
            // Only a correlated nonterminal seal needs to keep its status listener.
            let pendingStatus = false;
            if ('result' in response) {
              const result = captureUploadResult(response.result, upload.uploadId,upload.rail);
              pendingStatus = result.status === 'pending' || result.status === 'uploading';
            }
            if (!pendingStatus) releaseUpload(uploads, counter);
          }
          resolve(response);
        }, reject });
        try { native.postMessage(encoded); }
        catch { pending.delete(counter); window.clearTimeout(timer); reject(); released(); }
      });
}

function createCapabilityRequester(native: NativeHost, generation: string, pending: Map<number, PendingRequest>, uploads: Map<number, UploadState>,
  state: {active(): boolean; next(): number; reserve(): void; released(): void; timeouts: NativeClientOptions['requestTimeoutsMs']}) {
  return (message: NappletMessage, upload?: NativeUploadRequest, timeoutMs?: number): Promise<NappletMessage> => {
    const deferred = deferredRequest(message);
    const ordinary = ordinaryReceiptCount(pending);
    const approvalFull = usesNativeApproval(message.type) && pending.size - ordinary >= 4;
    if (!state.active() || approvalFull || ordinary >= (deferred ? 12 : 4) || !('id' in message) || typeof message.id !== 'string') return Promise.reject(new Error('Native capability unavailable'));
    if (upload && (message.type !== 'upload.__seal' || uploads.size >= 2 || typeof upload.uploadId !== 'string' ||
      upload.uploadId.length === 0 || upload.uploadId.length > 128)) return Promise.reject(new Error('Native upload unavailable'));
    const counter = state.next(), id = message.id;
    const encoded = JSON.stringify({type: 'capability', sessionId: generation, sequence: counter,
      message: JSON.stringify(message), ...(deferred ? {deferred: true} : {})});
    if (new TextEncoder().encode(encoded).length > maxBytes) return Promise.reject(new Error('Native request too large'));
    state.reserve();
    return enqueueRequest(native, pending, uploads, state.released, {counter, encoded, id, type: message.type,
      timeoutMs: timeoutMs ?? state.timeouts?.[message.type] ?? ordinaryTimeoutMs, ...(upload ? {upload} : {})});
  };
}

function createPresentationRequests(request: (message: NappletMessage) => Promise<NappletMessage>) {
  let sequence = 0;
  const nextId = () => {
    if (!Number.isSafeInteger(++sequence)) throw new Error('Presentation sequence exhausted');
    return `hg-${sequence}-${crypto.randomUUID()}`;
  };
  return {
    async routing(message: RoutingMessage | Readonly<{type: 'routing.__register'}>): Promise<NappletMessage | null> {
      const id = nextId();
      const wrapper = {type: 'routing.call', id, message}, response = await request(wrapper);
      if (!('response' in response)) throw new Error('Missing routing response');
      if (message.type === 'routing.__register') { if (response.response !== null) throw new Error('Invalid registration response'); return null; }
      return captureRoutingReply(response.response, message);
    },
    async notify(message: NotifyMessage | Readonly<{type: 'notify.__register'}>): Promise<NappletMessage | null> {
      const id = nextId(), wrapper = {type: 'routing.call', id, message};
      const response = await request(wrapper);
      if (!('response' in response)) throw new Error('Missing notification response');
      if (message.type === 'notify.__register') {if (response.response !== null) throw new Error('Invalid registration response'); return null;}
      return captureNotifyReply(response.response, message);
    },
    async config(message: ConfigMessage): Promise<NappletMessage | null> {
      const id = nextId(), wrapper = {type: 'routing.call', id, message};
      const response = await request(wrapper);
      if (!('response' in response)) throw new Error('Missing configuration response');
      if (message.type === 'config.get' && response.response === null) return null;
      return captureConfigReply(response.response, message);
    },
  };
}

function createStreamAdmission(streams: Map<number,StreamState>, canStart: () => boolean,
  start: (request: StreamRequest, deliver: StreamState['deliver']) => void) {
  const waitingScoped = new Map<string, WaitingStream>();
  const callerIds = new RequestHistory(SUBSCRIPTION_LIMITS.callerIds);
  const hasOutbox = () => Array.from(streams.values()).some(stream => stream.domain === 'outbox');
  function removeWaiting(subId:string):WaitingStream|undefined {
    const waiting=waitingScoped.get(subId);
    if(waiting){waitingScoped.delete(subId);window.clearTimeout(waiting.timer);}
    return waiting;
  }
  function closeWaiting(waiting:WaitingStream):void {
    waiting.deliver({type:'relay.closed',subId:waiting.request.subId,reason:'relay subscription unavailable'} as NappletMessage);
  }
  function released():void {
    if(!canStart()||hasOutbox()||streams.size>=SUBSCRIPTION_LIMITS.rawSession)return;
    // A trusted terminal ACK precedes dispatch, so the matching native slot has been released.
    for(const subId of waitingScoped.keys()){
      const waiting=removeWaiting(subId)!;
      if(performance.now()>=waiting.expiresAt){closeWaiting(waiting);continue;}
      try{start(waiting.request,waiting.deliver);}catch{closeWaiting(waiting);}
      return;
    }
  }
  return Object.freeze({
    subscribe(message:NappletMessage,deliver:(message:NappletMessage)=>void):void {
      const outbox=message.type==='outbox.subscribe',request=outbox?parseOutboxSubscribe(message):parseRelaySubscribe(message);
      const mixed = outbox || hasOutbox();
      const sessionLimit = mixed ? SUBSCRIPTION_LIMITS.session : SUBSCRIPTION_LIMITS.rawSession;
      if(!canStart())throw new Error('Native subscription unavailable');
      if(streams.size>=sessionLimit){
        if(mixed||request.type!=='relay.subscribe'||!request.relay||waitingScoped.size>=SUBSCRIPTION_LIMITS.rawSession)throw new Error('Native subscription unavailable');
        if(callerIds.claim(request.subId))throw new Error('Native subscription unavailable');
        const expiresAt=performance.now()+scopedStartTimeoutMs;
        const timer=window.setTimeout(()=>{const waiting=removeWaiting(request.subId);if(waiting)closeWaiting(waiting);},scopedStartTimeoutMs);
        waitingScoped.set(request.subId,{request,deliver,expiresAt,timer});
        return;
      }
      if(callerIds.claim(request.subId))throw new Error('Native subscription unavailable');
      start(request,deliver);
    },
    released,
    removeWaiting,
    destroy() {
      for(const waiting of waitingScoped.values())window.clearTimeout(waiting.timer);
      waitingScoped.clear();
    },
  });
}

/** Trusted top document only. A response never selects its destination window. */
function createStreamStarter(native:NativeHost,generation:string,streams:Map<number,StreamState>,reserve:()=>number,stopStream:(counter:number,notify:boolean)=>void){
  return (request:StreamRequest,deliver:StreamState['deliver'],legacy=false):void=>{
    const counter=reserve();
    const timer=window.setTimeout(()=>stopStream(counter,true),ordinaryTimeoutMs);
    streams.set(counter,{...(legacy?{legacy:true as const}:{}),domain:request.type==='outbox.subscribe'?'outbox':'relay',subId:request.subId,
      filters:request.filters,timer,delivery:0,eose:false,controlRevision:-1,deliver});
    try {native.postMessage(JSON.stringify({type:'relay-stream',sessionId:generation,sequence:counter,message:JSON.stringify(legacy?{...request,type:'legacy.subscribe'}:request)}));}
    catch{stopStream(counter,true);}
  };
}

function createLegacyReads(streams: Map<number, StreamState>, active: () => boolean,
  startStream: ReturnType<typeof createStreamStarter>, stopStream: (counter: number, notify: boolean, id?: string) => void) {
  const legacyIds = new Set<string>();
  return {
    legacySubscribe(message: ReturnType<typeof parseRelaySubscribe>, deliver: (message: import('../../src/network/relay-subscription-contract').RelaySubscriptionMessage) => void): void {
      const request = parseRelaySubscribe(message);
      if (!active() || !request.relay || streams.size >= SUBSCRIPTION_LIMITS.rawSession || legacyIds.has(request.subId) || legacyIds.size >= 4096) throw new Error('Legacy native read unavailable');
      legacyIds.add(request.subId);
      startStream(request, message => deliver(message as import('../../src/network/relay-subscription-contract').RelaySubscriptionMessage), true);
    },
    legacyClose(message: ReturnType<typeof parseRelayClose>): void {
      const request = parseRelayClose(message);
      for (const [counter, stream] of streams) if (stream.legacy && stream.subId === request.subId) {stopStream(counter, false, request.id); return;}
    },
  };
}
function createMediaSender(native: NativeHost, generation: string, active: () => boolean, next: () => number, reserve: () => void) {
  return (message: MediaRequest): boolean => {
    if (!active()) return false;
    const encoded = JSON.stringify({type:'media', sessionId:generation, sequence:next(), message});
    if (new TextEncoder().encode(encoded).length > 32 * 1024) return false;
    reserve();
    try {native.postMessage(encoded); return true;} catch {return false;}
  };
}
export function createNativeClient(native: NativeHost, generation: string, options: NativeClientOptions = {}) {
  let sequence = 0, disposed = false;
  const pending = new Map<number, PendingRequest>();
  const streams = new Map<number, StreamState>();
  const uploads = new Map<number, UploadState>();
  const cvm=createCvmNative(native,generation,()=>{if(disposed||sequence>=Number.MAX_SAFE_INTEGER)throw new Error('Native session closed');return ++sequence;},value=>options.onCvm?.(value));
  const mesh = createMeshNative(native, generation, options.mesh, () => {if (sequence >= Number.MAX_SAFE_INTEGER) throw new Error('Native sequence exhausted'); return ++sequence;}, () => !disposed);
  const closeNative = (subId:string,domain:'relay'|'outbox'|'legacy',id?:string):void => {
    if(disposed || sequence >= Number.MAX_SAFE_INTEGER)return;
    const counter=++sequence;
    try { native.postMessage(JSON.stringify({type:'capability',sessionId:generation,sequence:counter,
      message:JSON.stringify({type:domain+'.close',id:id??'native-close-'+counter,subId})})); } catch { /* Native revocation also closes the stream. */ }
  };
  const stopStream = (counter:number,notify:boolean,id?:string):void => {
    const stream=streams.get(counter);if(!stream)return;
    streams.delete(counter);window.clearTimeout(stream.timer);closeNative(stream.subId,stream.legacy?'legacy':stream.domain,id);
    if(notify)stream.deliver({type:stream.domain+'.closed',subId:stream.subId,reason:'relay subscription unavailable'} as NappletMessage);
  };
  const acknowledge=(envelope:StreamEnvelope):void => {
    if(sequence>=Number.MAX_SAFE_INTEGER)throw new Error('Native sequence exhausted');
    native.postMessage(JSON.stringify({type:'relay-stream-ack',sessionId:generation,sequence:++sequence,streamSequence:envelope.sequence,delivery:envelope.delivery}));
  };
  const startStream=createStreamStarter(native,generation,streams,()=>{if(disposed||sequence>=Number.MAX_SAFE_INTEGER)throw new Error('Native subscription unavailable');return ++sequence;},stopStream);
  const admission = createStreamAdmission(streams, () => !disposed && sequence < Number.MAX_SAFE_INTEGER, startStream);
  const postRequest = createCapabilityRequester(native, generation, pending, uploads, {active: () => !disposed && sequence < Number.MAX_SAFE_INTEGER,
    next: () => sequence + 1, reserve: () => { sequence++; }, released: () => resources.released(), timeouts: options.requestTimeoutsMs});
  const resources = createResourceAdmission(() => !disposed && ordinaryReceiptCount(pending) < 4 && sequence < Number.MAX_SAFE_INTEGER,
    (message, remaining) => postRequest(message, undefined, remaining));
  const resourceRequest = (message: NappletMessage, owner: string, assertActive?: () => void, timeoutMs = options.requestTimeoutsMs?.[message.type] ?? ordinaryTimeoutMs): Promise<NappletMessage> => {
    if (message.type === 'resource.cancel' && resources.cancel(owner)) return Promise.resolve({type: 'resource.cancel.result', id: owner} as NappletMessage);
    return resources.request(message, owner, timeoutMs, assertActive);
  };
  const request = (message: NappletMessage, upload?: NativeUploadRequest, timeoutMs?: number): Promise<NappletMessage> =>
    !upload && ['resource.bytes', 'resource.bytesMany', 'resource.info', 'resource.__chunk', 'resource.cancel'].includes(message.type) && 'id' in message && typeof message.id === 'string'
      ? resourceRequest(message, message.id, undefined, timeoutMs) : postRequest(message, upload, timeoutMs);
  const routing = createRoutingReceiver(generation, options.onRouting, delivery => {
    if (sequence >= Number.MAX_SAFE_INTEGER) throw new Error('Native sequence exhausted');
    native.postMessage(JSON.stringify({type: 'routing-ack', sessionId: generation, sequence: ++sequence, delivery}));
  });
  const receiving: NativeReceiveState = {generation, pending, streams, uploads, stopStream, acknowledge, released:admission.released, requestReleased: resources.released, routing, media:options.onMedia, identity:options.onIdentity};
  const receive = (raw: unknown): void => {if (!disposed) receiveNative(raw, receiving);};
  const android = (event: { data: unknown }): void => receive(event.data);
  const ios = (event: MessageEvent): void => {
    if (event.isTrusted && event.source === window && event.data?.type === 'hypergolic.native-response' &&
        Object.keys(event.data).length === 2) receive(event.data.message);
  };
  native.addEventListener?.('message', android);
  window.addEventListener('message', ios);
  return Object.freeze({
    idleForCheckpoint: () => !disposed && pending.size === 0 && streams.size === 0 && uploads.size === 0,
    ...createLegacyReads(streams, () => !disposed, startStream, stopStream),
    cvm:cvm.request,
    subscribe: admission.subscribe,
    close(message:NappletMessage):void {
      const outbox=message.type==='outbox.close',request=outbox?parseOutboxClose(message):parseRelayClose(message);
      if(!outbox&&admission.removeWaiting(request.subId))return;
      for(const [counter,stream] of streams)if(stream.subId===request.subId&&stream.domain===(outbox?'outbox':'relay')){stopStream(counter,false,request.id);return;}
    },
    sendMedia: createMediaSender(native, generation, () => !disposed && sequence < Number.MAX_SAFE_INTEGER, () => sequence + 1, () => {sequence++;}),
    request, resourceRequest, mesh,
    ...createPresentationRequests(request),
    destroy(): void {
      disposed = true;
      resources.destroy();
      mesh.destroy();
      cvm.destroy();
      native.removeEventListener?.('message', android);
      window.removeEventListener('message', ios);
      for (const request of pending.values()) { window.clearTimeout(request.timer); request.reject(); }
      pending.clear();
      for(const stream of streams.values())window.clearTimeout(stream.timer);
      streams.clear();
      admission.destroy();
      for (const counter of uploads.keys()) releaseUpload(uploads, counter);
    },
  });
}
