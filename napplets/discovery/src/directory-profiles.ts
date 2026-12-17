import {parseProfile, verifySignedEvent, type CatalogEntry, type Profile} from './catalog.ts';
import {query} from './host.ts';

export function nextAuthors(attemptedProfiles: Set<string>, selected: CatalogEntry | undefined,
  visibleEntries: readonly CatalogEntry[], search: readonly CatalogEntry[]): string[] {
  const candidates = [
    ...(selected ? [selected] : []),
    ...visibleEntries.slice(0, 12),
    ...search.slice(0, 24),
  ].map(({ publication }) => publication.publisher);
  return [...new Set(candidates)].filter(author => !attemptedProfiles.has(author)).slice(0, Math.min(4, 48 - attemptedProfiles.size));
}

export async function loadProfiles(authors: string[], profiles: Map<string, Profile>, active: () => boolean) {
  const now = Math.floor(Date.now() / 1000);
  const response = await query(authors.map(author => ({ kinds: [0], authors: [author], until: now, limit: 2 })));
  if (!active() || !Array.isArray(response) || response.length > 32) return false;
  let changed = false;
  for (const row of response) {
    const verified = verifySignedEvent(row?.event, { kinds: [0], authors, until: now }, now);
    if (!verified) continue;
    const profile = parseProfile(verified);
    if (!profile) continue;
    const author = verified.event.pubkey;
    const current = profiles.get(author);
    if (!current || current.timestamp < profile.timestamp ||
      (current.timestamp === profile.timestamp && profile.eventId < current.eventId)) {
      profiles.set(author, profile);
      changed = true;
    }
  }
  return changed;
}
