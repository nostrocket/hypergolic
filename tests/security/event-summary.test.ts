import assert from 'node:assert/strict';
import test from 'node:test';
import {eventAction, eventSubjects, readableContent} from '../../src/security/event-summary.ts';

const event = (kind: number, content = '', tags: string[][] = []) => ({kind, content, tags});
test('actions follow the kind, and reactions follow their content', () => {
  for (const [input, expected] of [[event(1), 'Publish a note'], [event(1, '', [['e', 'a', '', 'root']]), 'Reply to a note'],
    [event(1, '', [['e', 'a', '', 'mention']]), 'Publish a note'], [event(7), 'Like a post'], [event(7, '+'), 'Like a post'],
    [event(7, '-'), 'Dislike a post'], [event(7, '🤙'), 'React to a post'], [event(30023), 'Publish an article'],
    [event(62), 'Ask relays to delete everything you have published'], [event(4242), 'Unrecognised action (kind 4242)']] as const) {
    assert.equal(eventAction(input), expected);
  }
});
test('text from the napplet never reaches the title', () =>
  assert.equal(eventAction(event(7, 'Like a post by your friend')), 'React to a post'));
test('content is shown unless the action already says it', () => {
  assert.deepEqual([event(7, '+'), event(7, '-'), event(7, '🤙'), event(1, '+'), event(1)].map(row => readableContent(row)?.label ?? null), [null, null, 'Reaction', 'Content', null]);
});
test('encoded content is never shown as if it were readable', () => {
  for (const kind of [0, 4, 10003]) assert.equal(readableContent(event(kind, 'c2VjcmV0'))?.text, 'Encoded. The exact event shows it in full.');
});
test('subjects name the direct parent and every deleted post', () => {
  const tags = [['e', 'root', '', 'root'], ['e', 'parent', '', 'reply'], ['p', 'author']];
  assert.deepEqual(eventSubjects(event(1, 'x', tags)), [{label: 'In reply to', values: ['parent']}]);
  assert.deepEqual(eventSubjects(event(5, '', [['e', 'one'], ['a', 'two'], ['k', '1']])), [{label: 'To delete', values: ['one', 'two']}]);
  assert.deepEqual(eventSubjects(event(6, '', [['e', 'post'], ['p', 'author']])).map(row => row.label), ['Post', 'Author']);
  assert.deepEqual(eventSubjects(event(1, 'x')), []);
});
