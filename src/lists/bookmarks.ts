import type {NostrEvent} from 'nostr-tools/pure';
import {IdentityDataError, latestIdentityEvent, verifiedIdentityEvents} from '../identity/identity-contract.ts';
import {identityAddress} from '../identity/identity-projection.ts';
import type {RelayQueryService} from '../network/native-relay-query.ts';
import {parseQueryFilters} from '../network/relay-query-contract.ts';
import {utf8Bytes} from '../storage/codec.ts';

export const BOOKMARK_KIND = 10003;
const MAX_TAGS = 256;
const MAX_PLAINTEXT_BYTES = 65_536;
const HEX = /^[a-f0-9]{64}$/;
type Tags = readonly (readonly string[])[];

export interface BookmarkCryptography {
  supported(user: string): Promise<boolean>;
  decrypt(user: string, event: NostrEvent, assertActive: () => void): Promise<string>;
  encrypt(user: string, tags: Tags, assertActive: () => void): Promise<string>;
}

export function parsePrivateTags(raw: string): Tags {
  if (utf8Bytes(raw) > MAX_PLAINTEXT_BYTES) throw new IdentityDataError('invalid private bookmarks');
  let tags: unknown;
  try { tags = JSON.parse(raw); }
  catch { throw new IdentityDataError('invalid private bookmarks'); }
  if (!Array.isArray(tags) || tags.length > MAX_TAGS || !tags.every(tag =>
    Array.isArray(tag) && tag.length > 0 && tag.length <= MAX_TAGS && tag.every(field => typeof field === 'string'))) {
    throw new IdentityDataError('invalid private bookmarks');
  }
  return Object.freeze(tags.map(tag => Object.freeze(tag)));
}

export function bookmarkEntries(tags: Tags): readonly string[] {
  const entries: string[] = [];
  for (const [type, value] of tags) {
    if (type === 'e') {
      if (!value || !HEX.test(value)) throw new IdentityDataError('invalid private bookmarks');
      entries.push(value);
    } else if (type === 'a') {
      if (value === undefined) throw new IdentityDataError('invalid private bookmarks');
      identityAddress(value);
      entries.push(value);
    }
  }
  return Object.freeze([...new Set(entries)]);
}

/** One bounded, authoritative read of the selected owner's verified replaceable list. */
export function createBookmarkSource(queries: RelayQueryService, cryptography: BookmarkCryptography) {
  async function latest(user: string, signal: AbortSignal, active: () => void): Promise<NostrEvent | null> {
    const filters = parseQueryFilters([{kinds: [BOOKMARK_KIND], authors: [user], limit: 4}]);
    active();
    if (!queries.queryDetailed) throw new IdentityDataError('private bookmarks unavailable');
    const result = await queries.queryDetailed(filters, signal, active, {completeRelays: true});
    active();
    if (result.incomplete) throw new IdentityDataError('private bookmarks unavailable');
    return latestIdentityEvent(verifiedIdentityEvents(result.events.map(row => row.event), filters));
  }
  async function canOpen(user: string, active: () => void): Promise<void> {
    active();
    if (!await cryptography.supported(user)) throw new IdentityDataError('private bookmarks unsupported by the selected signer');
    active();
  }
  async function open(user: string, event: NostrEvent | null, active: () => void): Promise<Tags> {
    if (!event?.content) return [];
    if (event.content.includes('?iv=')) throw new IdentityDataError('legacy private bookmarks cannot be decrypted');
    try {
      const raw = await cryptography.decrypt(user, event, active);
      active();
      return parsePrivateTags(raw);
    } catch {
      active();
      throw new IdentityDataError('private bookmarks could not be decrypted');
    }
  }
  return Object.freeze({ latest, canOpen, open, async read(user: string, signal: AbortSignal, active: () => void) {
    await canOpen(user, active);
    const event = await latest(user, signal, active);
    const entries = bookmarkEntries(await open(user, event, active));
    active();
    return entries;
  } });
}
