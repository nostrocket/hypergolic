import type {UnsignedEventTemplate} from './event-snapshot.ts';

type SummaryEvent = Pick<UnsignedEventTemplate, 'kind' | 'content' | 'tags'>;
/** What signing one event of this kind does, in the user's words. */
const actions: Readonly<Record<number, string>> = Object.freeze({
  0: 'Update your public profile', 1: 'Publish a note', 3: 'Replace your follow list', 4: 'Send a private message',
  5: 'Ask relays to delete posts', 6: 'Repost a note', 8: 'Award a badge', 9: 'Send a group message',
  11: 'Start a thread', 16: 'Repost', 17: 'React to a website', 20: 'Publish a photo', 21: 'Publish a video',
  22: 'Publish a short video', 40: 'Create a public channel', 41: 'Update a public channel', 42: 'Send a channel message',
  62: 'Ask relays to delete everything you have published', 78: 'Save app data', 1018: 'Vote in a poll', 1063: 'Share a file',
  1068: 'Publish a poll', 1111: 'Comment', 1222: 'Publish a voice message', 1244: 'Reply with a voice message',
  1311: 'Send a live chat message', 1337: 'Share a code snippet', 1984: 'Report a post or account', 1985: 'Label a post or account',
  9000: 'Add someone to a group', 9001: 'Remove someone from a group', 9002: 'Edit a group', 9005: 'Delete a group message',
  9007: 'Create a group', 9008: 'Delete a group', 9009: 'Create a group invitation', 9021: 'Ask to join a group',
  9022: 'Leave a group', 9041: 'Publish a zap goal', 9802: 'Publish a highlight',
  10000: 'Replace your mute list', 10001: 'Replace your pinned notes', 10002: 'Replace your public relay list',
  10003: 'Replace your bookmarks', 10004: 'Replace your communities list', 10005: 'Replace your public chats list',
  10006: 'Replace your blocked relays', 10007: 'Replace your search relays', 10009: 'Replace your groups list',
  10015: 'Replace your interests', 10030: 'Replace your emoji list', 10050: 'Replace your message relays',
  10063: 'Replace your media servers', 24242: 'Authorise a file upload', 30000: 'Save a follow set', 30002: 'Save a relay set', 30003: 'Save a bookmark set',
  30004: 'Save a curated list', 30008: 'Replace your profile badges', 30009: 'Save a badge', 30017: 'Save a shop',
  30018: 'Save a product', 30023: 'Publish an article', 30024: 'Save a draft article', 30030: 'Save an emoji set',
  30078: 'Save app data', 30267: 'Save a list of apps', 30311: 'Publish a live event', 30315: 'Update your status',
  30402: 'Publish a listing', 30818: 'Publish a wiki article', 31922: 'Publish a calendar event',
  31923: 'Publish a calendar event', 31924: 'Save a calendar', 31925: 'Answer a calendar invitation',
  31989: 'Recommend an app', 35129: 'Publish a napplet', 34550: 'Save a community', 39089: 'Save a starter pack', 39701: 'Save a web bookmark',
});

const parent = (event: SummaryEvent) => {
  const posts = event.tags.filter(tag => tag[0] === 'e' && tag[1] && tag[3] !== 'mention');
  return (posts.find(tag => tag[3] === 'reply') ?? posts.find(tag => tag[3] === 'root') ?? posts.at(-1))?.[1];
};
/** Never includes text from the event, which the requesting napplet wrote. */
export function eventAction(event: SummaryEvent): string {
  if (event.kind === 7) return event.content === '' || event.content === '+' ? 'Like a post'
    : event.content === '-' ? 'Dislike a post' : 'React to a post';
  if (event.kind === 1 && parent(event)) return 'Reply to a note';
  return actions[event.kind] ?? `Unrecognised action (kind ${event.kind})`;
}
/** Profiles are JSON. Private messages and bookmarks are encrypted. */
const encodedKinds = [0, 4, 10003];
/** Null when the action already says everything the content does. */
export function readableContent({kind, content}: SummaryEvent): Readonly<{label: string; text: string}> | null {
  if (content === '' || kind === 7 && (content === '+' || content === '-')) return null;
  if (encodedKinds.includes(kind)) return {label: 'Content', text: 'Encoded. The exact event shows it in full.'};
  return {label: kind === 7 ? 'Reaction' : 'Content', text: content};
}

export type EventSubject = Readonly<{label: string; values: readonly string[]}>;
const values = (event: SummaryEvent, names: readonly string[]) => {
  const wanted = new Set<string | undefined>(names);
  return event.tags.flatMap(([name, value]) => value && wanted.has(name) ? [value] : []);
};
/** The posts, accounts or relays this event acts on. */
export function eventSubjects(event: SummaryEvent): readonly EventSubject[] {
  const rows: EventSubject[] = [];
  const add = (label: string, found: readonly (string | undefined)[]) => {
    const present = found.filter(value => value !== undefined);
    if (present.length) rows.push({label, values: present});
  };
  switch (event.kind) {
    case 1: add('In reply to', [parent(event)]); break;
    case 5: add('To delete', values(event, ['e', 'a'])); break;
    // NIP-25: when a reaction names several, the last one is its target.
    case 6: case 7: case 16: add('Post', values(event, ['e', 'a']).slice(-1)); add('Author', values(event, ['p']).slice(-1)); break;
    case 17: add('Website', values(event, ['i', 'r']).slice(0, 1)); break;
    case 62: add('Relays', values(event, ['relay'])); break;
    case 1111: add('Commenting on', values(event, ['e', 'a', 'i']).slice(0, 1)); break;
    case 1984: add('Post', values(event, ['e'])); add('Account', values(event, ['p'])); break;
    case 9000: case 9001: add('Account', values(event, ['p'])); break;
  }
  return rows;
}
