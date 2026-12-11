import type {NostrEvent} from 'nostr-tools/pure';
import {captureUnsignedEventTemplate} from '../security/event-snapshot.ts';
import {publicKey, text, utf8Bytes} from '../storage/codec.ts';

export const DIRECT_QUERY = 'relay.queryDirect';
export const DIRECT_PREPARE = 'relay.prepareDirect';
export const DIRECT_PUBLISH = 'relay.publishDirect';
export const DIRECT_OPERATION = 'relay.publishEncrypted';
export const DIRECT_PROJECTION = 'hypergolic.relay-direct/1';
export const DIRECT_PLAINTEXT_BYTES = 8192;
export type DirectScheme = 'nip04' | 'nip44';

export function directRecipient(event: Pick<NostrEvent, 'kind' | 'tags'>): string {
  const recipients = event.tags.filter(tag => tag[0] === 'p');
  const tag = recipients[0];
  if (event.kind !== 4 || recipients.length !== 1 || (tag?.length ?? 0) < 2) throw Error('invalid direct-message recipient');
  return publicKey(tag?.[1]);
}

export function directScheme(payload: string): DirectScheme {
  if (payload.length > 23_000) throw Error('invalid direct-message ciphertext');
  if (/^[A-Za-z0-9+/]+={0,2}\?iv=[A-Za-z0-9+/]{22}==$/.test(payload)) return 'nip04';
  if (payload.length >= 132 && payload.length % 4 === 0 && /^A[g-v][A-Za-z0-9+/]*={0,2}$/.test(payload)) return 'nip44';
  throw Error('invalid direct-message ciphertext');
}

export function directPlaintext(value: unknown): string {
  if (typeof value !== 'string' || !value || utf8Bytes(value) > DIRECT_PLAINTEXT_BYTES) throw Error('invalid direct-message content');
  return value;
}

/** The input is the original, verified NIP-01 event. The projected content has no signature of its own. */
export function projectVerifiedDirect(event: NostrEvent, plaintext: unknown, recipient: string) {
  if (directRecipient(event) !== recipient) throw Error('invalid direct-message recipient');
  const projected = {id:event.id, pubkey:event.pubkey, created_at:event.created_at, kind:event.kind,
    tags:event.tags, content: directPlaintext(plaintext), sig:event.sig};
  return Object.freeze({event:projected, projection:DIRECT_PROJECTION, encryption:directScheme(event.content)});
}

export function captureDirectPublish(value: unknown, user: string) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.getPrototypeOf(value) !== Object.prototype) {
    throw Error('invalid direct-message request');
  }
  const request = value as Record<string, unknown>;
  if (request.type !== DIRECT_OPERATION || Object.keys(request).some(key => !['type', 'id', 'recipient', 'encryption', 'event'].includes(key))) {
    throw Error('invalid direct-message request');
  }
  const id = text(request.id, 128), recipient = publicKey(request.recipient);
  const encryption = request.encryption ?? 'nip44';
  if (recipient === user || (encryption !== 'nip04' && encryption !== 'nip44')) throw Error('invalid direct-message request');
  const template = captureUnsignedEventTemplate(request.event, user);
  const tags = template.tags.filter(tag => tag[0] === 'p');
  if (template.kind !== 4 || tags.length && (tags.length !== 1 || tags[0]?.length !== 2 || tags[0][1] !== recipient)) {
    throw Error('invalid direct-message recipient');
  }
  // Keep the envelope narrow so no caller-supplied tag can reveal the plaintext or a second recipient.
  if (template.tags.some(tag => tag[0] !== 'p')) throw Error('invalid direct-message tags');
  const content = directPlaintext(template.content);
  if (utf8Bytes(content) > 4096) throw Error('direct-message publication is too large');
  const event = Object.freeze({...template, content, tags: Object.freeze([Object.freeze(['p', recipient])])});
  return Object.freeze({id, recipient, encryption, event});
}
