import type {KeysAuthority} from './keys-adapter';
import type {NativeHost} from './native-client';
import {enqueueRequest, type PendingRequest} from './native-request-receipts';

export function createKeysAuthority(native: NativeHost, sessionId: string, pending: Map<number, PendingRequest>,
  next: () => number): KeysAuthority {
  const type = 'keys.binding';
  const noUploads = new Map();
  const encode = (sequence: number, key: string, lease: string, claim: boolean) =>
    JSON.stringify({type, sessionId, sequence, message: {key, lease, claim}});
  return {
    async claim(key, lease) {
      if ([...pending.values()].filter(row => row.type === type).length >= 32) throw new Error('Too many key registrations');
      const counter = next();
      const response = await enqueueRequest(native, pending, noUploads, () => {}, {
        counter, encoded: encode(counter, key, lease, true), id: lease, type, timeoutMs: 3_000,
      });
      if (!('bound' in response) || typeof response.bound !== 'boolean') throw new Error('Invalid key binding response');
      return response.bound;
    },
    release(key, lease) {
      try {native.postMessage(encode(next(), key, lease, false));}
      catch { /* Native teardown releases the generation's reservations. */ }
    },
  };
}
