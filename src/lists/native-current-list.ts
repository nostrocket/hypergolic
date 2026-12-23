import {latestIdentityEvent} from '../identity/identity-contract.ts';
import type {NativePublishedRelayPort} from '../napplets/native-published-relay.ts';
import {createNativeRelayQuery} from '../network/native-relay-query.ts';
import {parseQueryFilters, QUERY_LIMITS} from '../network/relay-query-contract.ts';
import {nativeRelayReads} from '../network/relay-read-queue.ts';
import {MAX_RELAYS_PER_ROLE, normalizeRelayUrl, type RelaySettingsSnapshot} from '../network/relay-settings.ts';
import type {OutboxAuthorResolver} from '../outbox/author-resolver.ts';
import type {CurrentListReader} from './list-replacement.ts';

const timeoutMs = 7500;
/** The requesting napplet chooses none of these relays, so it cannot hide the user's current list. */
export function createCurrentListReader(native: NativePublishedRelayPort, resolver: OutboxAuthorResolver,
  settings: () => RelaySettingsSnapshot): CurrentListReader {
  const query = (relays: readonly string[]) => createNativeRelayQuery(native,
    () => [...new Set(relays.map(normalizeRelayUrl))].slice(0, MAX_RELAYS_PER_ROLE), undefined, {queue: nativeRelayReads});
  async function writeRelays(user: string, signal: AbortSignal, active: () => void): Promise<readonly string[]> {
    try { return (await resolver.resolve(user, user, 'read', signal, active, false, timeoutMs)).list?.write ?? []; }
    catch { active(); return []; }
  }
  return Object.freeze({
    async read(kind, user, signal, active) {
      const own = kind === 3 ? await writeRelays(user, signal, active) : [];
      active();
      const {networkRelays, lookupRelays} = settings();
      const result = await query([...own, ...networkRelays, ...lookupRelays]).queryDetailed(
        parseQueryFilters([{authors: [user], kinds: [kind], limit: QUERY_LIMITS.events}]), signal, active, {timeoutMs, followOwner: user});
      active();
      const event = latestIdentityEvent(result.events.map(row => row.event));
      if (!event && result.incomplete) throw new Error('Current list unavailable');
      return {event, partial: result.incomplete};
    },
    async profiles(pubkeys, signal, active) {
      const {networkRelays, lookupRelays} = settings();
      const result = await query([...lookupRelays, ...networkRelays]).queryDetailed(
        parseQueryFilters([{authors: [...pubkeys], kinds: [0], limit: QUERY_LIMITS.events}]), signal, active, {timeoutMs, enrichment: true});
      return result.events.map(row => row.event);
    },
  });
}
