import {DIRECT_PUBLISH} from '../../src/relay/direct-contract';
import {BOOKMARK_PUBLISH} from '../../src/lists/bookmarks-contract';
import type {NappletMessage} from '@kehto/runtime';
import {type UploadRail, captureUploadResult} from '../../src/uploads/upload-contract';
import type {NativeHost} from './native-client';
import {NativeRequestRevoked} from './native-revocation.ts';

const socialApprovals = new Set(['common.follow', 'common.unfollow', 'common.react', 'common.report']);
export function usesNativeApproval(type: string): boolean {
  return type === 'relay.publish' || type === 'outbox.publish' || type === BOOKMARK_PUBLISH || type === DIRECT_PUBLISH || socialApprovals.has(type);
}

// The native approval authority holds its own four requests per document.
// All receipts still share generation, sequence, timeout and teardown checks.
export function ordinaryReceiptCount(pending: ReadonlyMap<number, PendingRequest>): number {
  let ordinary = 0;
  for (const request of pending.values()) if (!usesNativeApproval(request.type) && request.type !== 'keys.binding') ordinary++;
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
export type PendingRequest={type:string;id:string;timer:number;resolve:(message:NappletMessage)=>void;reject:(reason?: Error)=>void};
export function receiveOrdinary(envelope:{sequence:number;response:unknown},pending:Map<number,PendingRequest>,released:()=>void):void {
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
export type UploadState = {expiry: number; uploadId: string; rail:UploadRail|undefined; delivery: number; bytesSent: number; onStatus(message: NappletMessage): void};
export function releaseUpload(uploads: Map<number, UploadState>, sequence: number): void {
  const listener = uploads.get(sequence);
  if (listener) window.clearTimeout(listener.expiry);
  uploads.delete(sequence);
}

export type NativeUploadRequest = Readonly<{uploadId: string; rail?:UploadRail; onStatus(message: NappletMessage): void}>;
export function enqueueRequest(native: NativeHost, pending: Map<number, PendingRequest>, uploads: Map<number, UploadState>, released: () => void,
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
