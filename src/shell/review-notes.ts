import {isNeighborhoodAddress} from '../neighbor/address.ts';
import type {ApprovalItem} from '../security/approval-contract.ts';
import {eventAction, eventSubjects, readableContent} from '../security/event-summary.ts';
import {publicProfileRows} from './public-profile-review.ts';

/** One part of a signing review. `exact` marks identifiers, which are set in a fixed-width font. */
export type ReviewNote = Readonly<{label: string; text: string; exact?: true}>;

function commonAction(common: NonNullable<ApprovalItem['common']>): string {
  const request = common.request;
  if (request.type === 'common.follow') return 'Follow people';
  if (request.type === 'common.unfollow') return 'Unfollow people';
  if (request.type === 'common.react') return eventAction(common.publication!.event.event);
  return request.target.type === 'event' ? 'Report event' : 'Report account';
}

/** What the user asked for, which can say more than the event kind does. */
export function requestedAction(item: ApprovalItem): string {
  if (item.bookmarks?.members) {
    const list = item.bookmarks.members.kind === 10000 ? 'mute list' : item.bookmarks.members.kind === 30000 ? 'follow set' : 'starter pack';
    return item.bookmarks.action === 'add' ? 'Add public keys to ' + list : 'Remove public keys from ' + list;
  }
  if (item.bookmarks) return item.bookmarks.action === 'add' ? 'Save private bookmarks' : 'Remove private bookmarks';
  if (item.recommendation) return item.recommendationAction === 'remove' ? 'Remove recommendations' : 'Recommend publicly';
  if (item.appData) {
    const body = item.appData.record.body;
    if (body.deleted) return 'Unpublish public record';
    return body.previous ? 'Update public record' : 'Publish public record';
  }
  if (isNeighborhoodAddress(item.outbox?.destinations[0]?.relay)) return 'Sign and send nearby';
  return item.common ? commonAction(item.common) : eventAction(item.event.event);
}

const note = (label: string, text: string): ReviewNote => ({label, text});
const exact = (label: string, text: string): ReviewNote => ({label, text, exact: true});

/** The event itself names the target of a reaction or report. */
function commonNotes({request}: NonNullable<ApprovalItem['common']>): ReviewNote[] {
  if (request.type === 'common.follow' || request.type === 'common.unfollow') return [exact('Targets', [...new Set(request.pubkeys)].join('\n'))];
  return request.type === 'common.report' ? [note('Report reason', request.reason)] : [];
}
function recommendationNotes(item: ApprovalItem): ReviewNote[] {
  if (!item.recommendation) return [];
  const action = item.recommendationAction === 'remove' ? 'Remove from your public recommendations' : 'Add to your public recommendations';
  const relays = item.recommendationExcludedRelays;
  return [note('', `${action} on ${relays ? 'the reachable Network relays for this request only.' : 'the selected Network relays.'}`),
    exact('', item.recommendation), ...(relays ? [
      note('', 'The excluded relays could hold a newer list. This replacement may miss changes that were not returned by the reachable relays.'),
      note('', 'This approval applies only to this publication. Your Network relay settings stay unchanged.'),
      exact('Excluded from this publication', relays.join('\n'))] : [])];
}
function listNotes(list: NonNullable<ApprovalItem['bookmarks']>): ReviewNote[] {
  if (!list.members) return [note('', 'Your selected relays receive the encrypted bookmark list.'), exact('Event references', list.items.join('\n'))];
  return [note('', 'Your selected relays receive the updated list. Membership is public.'),
    ...(list.title ? [note('New public title', list.title)] : []),
    ...(list.members.identifier ? [exact('List', list.members.identifier)] : []),
    exact('Changed public keys', list.items.join('\n'))];
}
function recordNotes(record: NonNullable<ApprovalItem['appData']>['record'], content: string): ReviewNote[] {
  return [note('Record title', record.body.title),
    note('', record.body.deleted ? 'This publishes a public deletion marker. Older copies and linked files may remain available.'
      : 'Anyone may read and copy this record, including its links.'),
    exact('Record format', `${record.body.schema} · version ${record.body.version}`),
    exact('Collection / record ID', `${record.collection} / ${record.id}`),
    note('', `${new TextEncoder().encode(content).byteLength} bytes · All listed relays must accept this change.`)];
}
function profileNotes(content: string): ReviewNote[] {
  const rows = publicProfileRows(content);
  return [note('What becomes public', 'This replaces the profile for the signing identity above. Fields left out of the new profile are removed.'),
    ...(rows === null ? [note('Profile', content)] : rows.length === 0 ? [note('', 'The new profile has no fields.')]
      : rows.map(row => note(row.label, row.value)))];
}

/** What the shell knows about a request beyond the event itself. */
export function reviewNotes(item: ApprovalItem): readonly ReviewNote[] {
  const {kind, content} = item.event.event;
  return [
    ...recommendationNotes(item),
    ...(item.durableDelivery ? [note('', 'If a relay does not confirm delivery, Hypergolic will retry this signed event at the approved destinations while the app is open.')] : []),
    ...(item.direct ? [exact('Encrypted for', item.direct.recipient),
      note(`${item.direct.encryption === 'nip04' ? 'NIP-04' : 'NIP-44'} message`, item.direct.plaintext)] : []),
    ...(item.bookmarks ? listNotes(item.bookmarks) : []),
    ...(item.appData ? recordNotes(item.appData.record, content) : []),
    ...(item.common ? commonNotes(item.common) : []),
    ...(kind === 0 ? profileNotes(content) : [])];
}
/** The event's own content, unless a note already shows it decoded. */
export function reviewContent(item: ApprovalItem): ReviewNote | null {
  return item.direct || item.event.event.kind === 0 ? null : readableContent(item.event.event);
}
/** Targets named by the event. A list change describes its own. */
export function reviewSubjects(item: ApprovalItem): readonly ReviewNote[] {
  if (item.direct || item.bookmarks || item.replacement) return [];
  return eventSubjects(item.event.event).map(subject => exact(subject.label, subject.values.join('\n')));
}
