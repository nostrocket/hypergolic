import {assertMemberTags, type MemberList} from './public-members.ts';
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

export function validateBookmarkReferences(tags: Tags): void {
  for (const [type, value] of tags) {
    if (type === 'e') {
      if (!value || !HEX.test(value)) throw new IdentityDataError('invalid private bookmarks');
    } else if (type === 'a') {
      if (value === undefined) throw new IdentityDataError('invalid private bookmarks');
      identityAddress(value);
    }
  }
}

/** One bounded, authoritative read of the selected owner's verified replaceable list. */
export function createBookmarkSource(queries: RelayQueryService, cryptography: BookmarkCryptography) {
  async function latest(user: string, signal: AbortSignal, active: () => void, members?: MemberList): Promise<NostrEvent | null> {
    const filters = parseQueryFilters([{kinds: [members?.kind ?? BOOKMARK_KIND], authors: [user], limit: 4,
      ...(members?.identifier ? {'#d':[members.identifier]} : {})}]);
    active();
    if (!queries.queryDetailed) throw new IdentityDataError('private bookmarks unavailable');
    const result = await queries.queryDetailed(filters, signal, active, {completeRelays: true});
    active();
    if (result.incomplete) throw new IdentityDataError('private bookmarks unavailable');
    const events = verifiedIdentityEvents(result.events.map(row => row.event), filters);
    const latest = latestIdentityEvent(events);
    if (members && latest) {
      assertMemberTags(latest.tags, members);
      if (events.some(event => event.created_at === latest.created_at && event.id !== latest.id)) {
        throw new IdentityDataError('conflicting public list revisions');
      }
    }
    return latest;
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
  return Object.freeze({latest, open});
}
