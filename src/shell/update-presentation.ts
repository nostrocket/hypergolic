import type {PublishedUpdateReview} from '../napplets/published-session.ts';
import {samePublishedPin, type NappletDescriptor} from './workspace.ts';

export type DisplayUpdate = Readonly<{
  pin: NappletDescriptor; checkedAt?: number; failed?: boolean; eventId?: string;
}>;

export function changedUpdateAccess(review: Pick<PublishedUpdateReview,
  'domains' | 'optionalDomains' | 'previousDomains' | 'previousOptionalDomains'>) {
  const {domains, optionalDomains, previousDomains, previousOptionalDomains} = review;
  if (!previousDomains || !previousOptionalDomains) return ['Previous access unavailable. Check all requested access below.'];
  const oldRequired = new Set(previousDomains);
  const oldOptional = new Set(previousOptionalDomains);
  const requested = new Set([...domains, ...optionalDomains]);
  const changes = [
    ['Now required', domains.filter(domain => !oldRequired.has(domain))],
    ['Now optional', optionalDomains.filter(domain => !oldOptional.has(domain))],
    ['Removed', [...previousDomains,...previousOptionalDomains].filter(domain => !requested.has(domain))],
  ] as const;
  const lines = changes.flatMap(([label, list]) => list.length ? [label + ' · ' + list.join(', ')] : []);
  return lines.length ? lines : ['No changes to requested access.'];
}

export function forInstalledPin(entries: readonly DisplayUpdate[], pin: NappletDescriptor) {
  return entries.find(item => samePublishedPin(item.pin, pin) && item.eventId && item.eventId !== pin.eventId);
}

export function checkLabel(entry: DisplayUpdate) {
  const when = entry.checkedAt ? new Date(entry.checkedAt).toLocaleString() : undefined;
  if (entry.failed) return when ? 'Check failed · Last checked ' + when : 'Couldn’t check for updates';
  return when ? 'Last checked ' + when : 'Not checked yet';
}
