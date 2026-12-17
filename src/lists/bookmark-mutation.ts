import {encryptedEvent} from '../security/encrypted-event.ts';
import {normalizeRelayUrl, MAX_RELAYS_PER_ROLE} from '../network/relay-settings.ts';
import type {RelayQueryService} from '../network/native-relay-query.ts';
import {captureEventSnapshot, type EventSnapshot} from '../security/event-snapshot.ts';
import {assertOutboxEventFrameFits} from '../outbox/publication-contract.ts';
import {BOOKMARK_KIND, validateBookmarkReferences, createBookmarkSource, type BookmarkCryptography} from './bookmarks.ts';
import type {BookmarkMutation} from './bookmarks-contract.ts';

type Counts = Readonly<{added: number; removed: number; skipped: number}>;
type Revision = Readonly<{id: string | null; profile: string}>;
export type BookmarkGuard = Readonly<{
  action: BookmarkMutation['action'];
  members?: BookmarkMutation['members'];
  title?: string;
  items: readonly string[];
  counts: Counts;
  revalidate(signal: AbortSignal, active: () => void): Promise<void>;
  confirm(eventId: string, signal: AbortSignal, active: () => void): Promise<void>;
  release(): void;
}>;
type Prepared = Readonly<{id: string; generation: string; expires: number; event: EventSnapshot; guard: BookmarkGuard}>;

export class BookmarkMutationError extends Error {}

export function editPrivateBookmarks(tags: readonly (readonly string[])[], mutation: BookmarkMutation) {
  if (!mutation.members) validateBookmarkReferences(tags);
  const field = mutation.members ? 'p' : 'e';
  const present = new Set<string>();
  for (const tag of tags) if (tag[0] === field) present.add(tag[1]!);
  const requested = [...new Set(mutation.items)];
  const changed = Object.freeze(requested.filter(id => mutation.action === 'add' ? !present.has(id) : present.has(id)));
  const selected = new Set(changed);
  const added = mutation.action === 'add' ? changed.length : 0;
  const removed = mutation.action === 'remove' ? changed.length : 0;
  const output = mutation.action === 'add'
    ? [...tags, ...changed.map(id => [field, id])]
    : tags.filter(tag => tag[0] !== field || !selected.has(tag[1]!));
  if (output.length > 256) throw new BookmarkMutationError('list-unavailable');
  return {tags: output, changed, counts: Object.freeze({added, removed, skipped: mutation.items.length - changed.length})};
}

function createTicket(fields: Omit<Prepared,'guard'>, user: string, mutation: BookmarkMutation, changed: readonly string[],
  counts: Counts, revision: Revision, source: ReturnType<typeof createBookmarkSource>, prepared: Map<string,Prepared>,
  checkRelayProfile: (revision: Revision, check: () => void) => void): Prepared {
  const verifyRevision = async (expected: string | null, signal: AbortSignal, assertActive: () => void) => {
    const active = () => {
      if (signal.aborted || prepared.get(user) !== ticket) throw new BookmarkMutationError('list-conflict');
      checkRelayProfile(revision, assertActive);
    };
    active();
    const latest = await source.latest(user, signal, active, mutation.members);
    active();
    if ((latest?.id ?? null) !== expected) throw new BookmarkMutationError('list-conflict');
  };
  const ticket: Prepared = {
    ...fields,
    guard: Object.freeze({
      ...(mutation.title ? {title:mutation.title} : {}),
      ...(mutation.members ? {members: mutation.members} : {}), action: mutation.action, items: changed, counts,
      revalidate: (signal: AbortSignal, check: () => void) => verifyRevision(revision.id, signal, check),
      confirm: verifyRevision,
      release() { if (prepared.get(user) === ticket) prepared.delete(user); },
    }),
  };
  return ticket;
}

/** The host prepares one account-scoped, replaceable list mutation at a time. */
export function createBookmarkMutations(queries: RelayQueryService, cryptography: BookmarkCryptography, now = Date.now) {
  const source = createBookmarkSource(queries, cryptography);
  const preparing = new Set<string>();
  const prepared = new Map<string, Prepared>();
  function destinations(): readonly string[] {
    const rows = queries.destinations?.()?.map(normalizeRelayUrl);
    if (!rows?.length || rows.length > MAX_RELAYS_PER_ROLE || new Set(rows).size !== rows.length) throw new BookmarkMutationError('list-unavailable');
    return rows;
  }
  function checkRelayProfile(revision: Revision, active: () => void) {
    active();
    if (revision.profile !== JSON.stringify(destinations())) throw new BookmarkMutationError('list-conflict');
  }
  function expire() {
    for (const [user, value] of prepared) if (!claimed.has(value) && value.expires <= now()) prepared.delete(user);
  }
  const claimed = new WeakSet<Prepared>();
  return Object.freeze({
    supported: (user: string) => cryptography.supported(user),
    async prepare(user: string, generation: string, id: string, mutation: BookmarkMutation, signal: AbortSignal, assertActive: () => void) {
      expire();
      const active = () => {
        if (signal.aborted) throw new BookmarkMutationError('list-unavailable');
        assertActive();
      };
      active();
      if (preparing.has(user) || prepared.has(user)) throw new BookmarkMutationError('list-conflict');
      preparing.add(user);
      try {
        if (!await cryptography.supported(user)) throw new BookmarkMutationError('private-items-unsupported');
        active();
        const relays = destinations();
        const current = await source.latest(user, signal, active, mutation.members);
        const revision: Revision = {id: current?.id ?? null, profile: JSON.stringify(relays)};
        checkRelayProfile(revision, active);
        if (current && mutation.title) throw new BookmarkMutationError('list-conflict');
        if (!current && mutation.action === 'add' && !mutation.create) throw new BookmarkMutationError('list-not-found');
        // Public member changes never decrypt, replace or expose private entries.
        const members = mutation.members;
        if (members && current?.content && (!encryptedEvent(members.kind, current.content) || current.content.includes('?iv='))) {
          throw new BookmarkMutationError('private-items-unsupported');
        }
        const existing = members ? current?.tags ?? (members.identifier ? [['d',members.identifier], ...(mutation.title ? [['title',mutation.title]] : [])] : [])
          : await source.open(user, current, active);
        const {tags, changed, counts} = editPrivateBookmarks(existing, mutation);
        if (!changed.length) return Object.freeze({status: 'unchanged' as const, counts});
        const timestamp = Math.floor(now() / 1000);
        if (current && current.created_at >= timestamp) throw new BookmarkMutationError('list-conflict');
        const template = members
          ? {kind: members.kind, content: current?.content ?? '', tags, created_at: timestamp}
          : {kind: BOOKMARK_KIND, content: await cryptography.encrypt(user, tags, active),
          tags: current?.tags ?? [], created_at: timestamp};
        checkRelayProfile(revision, active);
        const event = captureEventSnapshot(template, user, relays);
        assertOutboxEventFrameFits(event.event, user);
        const ticket = createTicket({id, generation, event, expires: now() + 30_000}, user, mutation, changed, counts,
          revision, source, prepared, checkRelayProfile);
        prepared.set(user, ticket);
        // The private runtime receives only the encrypted unsigned event and an opaque request ID.
        return Object.freeze({status: 'prepared' as const, event: event.event, account: user});
      } catch (error) {
        active();
        throw error instanceof BookmarkMutationError ? error : new BookmarkMutationError('list-unavailable');
      } finally { preparing.delete(user); }
    },
    bind(user: string, generation: string, id: string, event: EventSnapshot): BookmarkGuard | null {
      expire();
      const ticket = prepared.get(user);
      if (!ticket || ticket.id !== id || ticket.generation !== generation || ticket.event.hash !== event.hash ||
        JSON.stringify(ticket.event.destinations) !== JSON.stringify(event.destinations)) return null;
      // A request ID cannot reserve a second native review, even with the exact template.
      if (claimed.has(ticket)) return null;
      claimed.add(ticket);
      return ticket.guard;
    },
    revoke(generation: string) {
      for (const [user, ticket] of prepared) if (ticket.generation === generation) prepared.delete(user);
    },
  });
}
