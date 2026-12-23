import {requiresNewFollowListConfirmation, type ApprovalItem, type NativeReviewContext} from '../security/approval-contract.ts';
import {listReplacementCopy, newFollowListCopy} from './list-replacement-copy.ts';
import {requestedAction, reviewNotes, type ReviewNote} from './review-notes.ts';

/** What the native review shows beside the event. Native code reads the event for itself and names it first. */
export function nativeReviewContext(item: ApprovalItem, names: Readonly<{napplet: string; account?: string}>): NativeReviewContext {
  const list = item.replacement && listReplacementCopy(item.replacement);
  const groups = list?.groups ?? [];
  const replaced: ReviewNote[] = list ? [{label: '', text: list.summary}, ...groups.map(group =>
    ({label: group.title, text: group.preview + (group.rest ? `\nand ${group.rest} more, listed under Show details` : ''), exact: true as const}))] : [];
  const confirmation = list?.confirm ?? (requiresNewFollowListConfirmation(item) ? newFollowListCopy : null);
  return {napplet: names.napplet, account: names.account || null, action: requestedAction(item),
    notes: [...replaced, ...reviewNotes(item)],
    details: groups.flatMap(group => group.rest > 0 ? [{label: group.title, text: group.all, exact: true as const}] : []),
    confirmation: confirmation && {title: confirmation.title, detail: confirmation.detail ?? '', label: confirmation.label}};
}
