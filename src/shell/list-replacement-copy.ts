import {LIST_PREVIEW, losesMuch, type ListChange, type ListReplacement} from '../lists/list-replacement.ts';
import {compactPublisher, formatNpub} from '../security/public-identity.ts';

const nouns = {follows: ['account', 'accounts'], relays: ['relay', 'relays']} as const;
const listNames = {follows: 'follow list', relays: 'relay list'} as const;
const count = (list: ListReplacement['list'], value: number) => `${value} ${nouns[list][value === 1 ? 0 : 1]}`;

export type ListGroup = Readonly<{title: string; preview: string; rest: number; all: string}>;
function group(replacement: ListReplacement, title: string, keys: readonly string[]): ListGroup | null {
  if (!keys.length) return null;
  const names = replacement.status === 'compared' ? replacement.names : {};
  const follows = replacement.list === 'follows';
  const label = (key: string) => !follows ? key : names[key] ? `${names[key]} · ${compactPublisher(key)}` : compactPublisher(key);
  return {title: `${title} · ${keys.length}`, preview: keys.slice(0, LIST_PREVIEW).map(label).join('\n'),
    rest: Math.max(0, keys.length - LIST_PREVIEW), all: keys.map(key => follows ? formatNpub(key) : key).join('\n')};
}
function summary(list: ListReplacement['list'], change: ListChange): string {
  if (!change.added.length && !change.removed.length && !change.changed.length) return `This keeps the same ${count(list, change.after)}.`;
  return `Your ${listNames[list]} has ${count(list, change.before)} now. After this it has ${change.after}.`;
}

type ConfirmationCopy = Readonly<{title: string; detail?: string; label: string}>;
export const newFollowListCopy: ConfirmationCopy = {title: 'Create a new follow list?',
  detail: 'Your configured relays returned no follow list. Publishing this list may replace an existing one held by other relays.',
  label: 'Create a list using only the accounts shown here'};
/** Every sentence about the change, separate from its layout so both can be tested. */
export function listReplacementCopy(replacement: ListReplacement): Readonly<{summary: string; groups: readonly ListGroup[]; confirm: ConfirmationCopy | null}> {
  const {list, next} = replacement, name = listNames[list];
  if (replacement.status === 'checking') return {summary: `Checking what this changes in your ${name}…`, groups: [], confirm: null};
  const only = `Replace my ${name} with only the ${nouns[list][1]} in this request`;
  const newList = [group(replacement, 'New list', next)].filter(row => row !== null);
  if (replacement.status === 'unavailable') return {
    summary: `Your current ${name} could not be read. This request replaces all of it, and anything not shown here is removed.`,
    groups: newList, confirm: {title: `Replace your ${name} without a comparison?`, label: only}};
  const {change} = replacement;
  if (change.current === null) return {
    summary: `Your relays returned no ${name}. Publishing this one may replace a list held by other relays.`,
    groups: newList, confirm: {title: `Create a new ${name}?`, label: only}};
  const groups = [group(replacement, 'Removed', change.removed), group(replacement, 'Added', change.added),
    list === 'relays' ? group(replacement, 'Changed', change.changed) : null].filter(row => row !== null);
  return {
    summary: summary(list, change) + (change.partial ? ' Some relays did not answer, so a newer list may exist.' : ''),
    groups, confirm: losesMuch(change) ? {
      title: change.after === 0 ? `Empty your ${name}?` : `Remove ${count(list, change.removed.length)}?`,
      label: `Remove ${change.removed.length} of my ${count(list, change.before)}`} : null};
}
