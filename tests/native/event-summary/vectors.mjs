/** Writes what the app's TypeScript says about many events, for the native copies to match. */
import {writeFileSync} from 'node:fs';
import {eventAction, eventSubjects, readableContent} from '../../../src/security/event-summary.ts';
import {formatNpub} from '../../../src/security/public-identity.ts';

const e = (id, marker) => marker === undefined ? ['e', id] : ['e', id, '', marker];
const tagSets = [
  [], [['e']], [['e', '']], [e('one')], [e('one', 'mention')], [e('one', 'root'), e('two', 'reply'), e('three')],
  [e('one'), e('two', 'root'), e('three', 'mention')], [e('one'), e('two')],
  [['a', 'address'], ['e', 'post'], ['p', 'first'], ['p', 'last'], ['i', 'topic'], ['r', 'https://example.org/'], ['relay', 'ALL_RELAYS'], ['relay', 'wss://one.example.org']],
];
const contents = ['', '+', '-', '🤙', 'Line one\nline two\t"quoted"', '+\u0301', 'Like a post'];
const events = [];
for (let kind = 0; kind <= 65535; kind++) events.push({kind, content: '', tags: []});
for (const kind of [0, 1, 4, 5, 6, 7, 16, 17, 62, 1111, 1984, 9000, 9001, 10003, 7777]) {
  for (const tags of tagSets) for (const content of contents) events.push({kind, content, tags});
}
const hex = text => Buffer.from(text).toString('hex');
const pack = values => values.map(hex).join(',');
const rows = events.map(event => {
  const content = readableContent(event);
  const shown = [...eventSubjects(event).map(row => [row.label, row.values.join('\n')]), ...(content ? [[content.label, content.text]] : [])];
  return ['event', event.kind, hex(event.content), event.tags.map(pack).join(';'), hex(eventAction(event)), shown.map(pack).join(';')].join('\t');
});
const keys = ['00'.repeat(32), 'ff'.repeat(32), ...Array.from({length: 40}, (_, index) => ((index + 1) * 0x9e3779b1 >>> 0).toString(16).padStart(8, '0').repeat(8))];
writeFileSync(process.argv[2], [...rows, ...keys.map(key => ['npub', key, formatNpub(key)].join('\t'))].join('\n') + '\n');
