import type {NostrEvent} from 'nostr-tools/pure';
import {normalizeRelayUrl} from '../network/relay-settings.ts';
import {boundedPublishedTitle} from '../napplets/published-identity.ts';
import {profileFromEvents} from '../identity/identity-contract.ts';

/** Kinds where one event replaces a whole list that other apps also depend on. */
export type ReplacedList = 'follows' | 'relays';
type ListEvent = Readonly<{kind: number; tags: readonly (readonly string[])[]}>;
/** `current` is the signed event the comparison used, or null when no relay returned a list. */
export type ListChange = Readonly<{current: NostrEvent | null; partial: boolean; before: number; after: number;
  added: readonly string[]; removed: readonly string[]; changed: readonly string[]}>;
export type ListReplacement = Readonly<{list: ReplacedList; next: readonly string[]} & (
  {status: 'checking'} | {status: 'unavailable'} | {status: 'compared'; change: ListChange; names: Readonly<Record<string, string>>})>;
/** A null event means every relay answered and none had a list. `partial` means some relays did not answer. */
export type CurrentList = Readonly<{event: NostrEvent | null; partial: boolean}>;
export type CurrentListReader = Readonly<{
  /** Rejects when no trustworthy answer is available. */
  read(kind: 3 | 10002, user: string, signal: AbortSignal, active: () => void): Promise<CurrentList>;
  profiles(pubkeys: readonly string[], signal: AbortSignal, active: () => void): Promise<readonly NostrEvent[]>;
}>;
/** Names are a convenience for the accounts shown first. Every key stays available in the review. */
export const LIST_PREVIEW = 20;
const roleLabels = ['', 'read', 'write', 'read and write'];

export function replacedList(kind: number): ReplacedList | null {
  return kind === 3 ? 'follows' : kind === 10002 ? 'relays' : null;
}
function relayUrl(value: string): string {
  try { return normalizeRelayUrl(value); } catch { return value; }
}
/** Entry to role. Accounts have no role. */
function entries(event: ListEvent): Map<string, string> {
  const rows = new Map<string, number>();
  for (const [name, value, marker] of event.tags) {
    if (value === undefined) continue;
    if (event.kind === 3 && name === 'p' && /^[0-9a-f]{64}$/.test(value)) rows.set(value, 0);
    if (event.kind === 10002 && name === 'r') {
      const relay = relayUrl(value), role = marker === 'read' ? 1 : marker === 'write' ? 2 : 3;
      rows.set(relay, (rows.get(relay) ?? 0) | role);
    }
  }
  return new Map([...rows].map(([key, role]) => [key, roleLabels[role]!]));
}
export function listEntries(event: ListEvent): readonly string[] {
  return Object.freeze([...entries(event)].map(([key, role]) => role ? `${key} (${role})` : key));
}
export function compareLists({event: current, partial}: CurrentList, next: ListEvent): ListChange {
  const before = current ? entries(current) : new Map<string, string>(), after = entries(next);
  const added: string[] = [], changed: string[] = [];
  for (const [key, role] of after) {
    const earlier = before.get(key);
    if (earlier === undefined) added.push(key);
    else if (earlier !== role) changed.push(`${key}: ${earlier} → ${role}`);
  }
  return Object.freeze({
    current, partial, before: before.size, after: after.size,
    added: Object.freeze(added), removed: Object.freeze([...before.keys()].filter(key => !after.has(key))), changed: Object.freeze(changed),
  });
}
/** Ten or more entries, a quarter of the list, or all of it. Losing one entry of several is an ordinary edit. */
export function losesMuch({before, after, removed}: ListChange): boolean {
  const count = removed.length;
  return before > 0 && after === 0 || count >= 10 || count > 1 && count * 4 >= before;
}
/** The signer must confirm again when much would be lost, or when nobody can say what would be lost. */
export function needsListConfirmation(replacement: ListReplacement): boolean {
  return replacement.status !== 'compared' || replacement.change.current === null || losesMuch(replacement.change);
}
/** Profile names first, then the name the user's own list gave the account. */
function accountNames(current: NostrEvent | null, profiles: readonly NostrEvent[]): Record<string, string> {
  const names: Record<string, string> = {};
  for (const [name, key, , petname] of current?.tags ?? []) {
    const label = name === 'p' && key && petname ? boundedPublishedTitle(petname) : '';
    if (label) names[key!] = label;
  }
  for (const key of new Set(profiles.map(event => event.pubkey))) {
    try {
      const profile = profileFromEvents(profiles.filter(event => event.pubkey === key));
      const label = boundedPublishedTitle(profile?.displayName ?? '') || boundedPublishedTitle(profile?.name ?? '');
      if (label) names[key] = label;
    } catch { /* An unreadable profile leaves the account's key as its label. */ }
  }
  return names;
}
/** Reports each stage. A failed read is reported, never treated as an empty list. */
export async function checkReplacement(reader: CurrentListReader | undefined, user: string, event: ListEvent,
  signal: AbortSignal, active: () => void, report: (next: ListReplacement) => void): Promise<void> {
  const list = replacedList(event.kind);
  if (!list) return;
  const base = {list, next: listEntries(event)};
  report(Object.freeze({...base, status: 'checking'}));
  let change: ListChange;
  try {
    if (!reader) throw new Error('No list reader');
    change = compareLists(await reader.read(event.kind as 3 | 10002, user, signal, active), event);
    active();
  } catch {
    report(Object.freeze({...base, status: 'unavailable'}));
    return;
  }
  report(Object.freeze({...base, status: 'compared', change, names: Object.freeze(accountNames(change.current, []))}));
  const shown = list === 'follows' ? [...change.removed.slice(0, LIST_PREVIEW), ...change.added.slice(0, LIST_PREVIEW)] : [];
  if (!shown.length) return;
  try {
    const profiles = await reader!.profiles(shown, signal, active);
    active();
    report(Object.freeze({...base, status: 'compared', change, names: Object.freeze(accountNames(change.current, profiles))}));
  } catch { /* Keys and saved names remain. */ }
}
