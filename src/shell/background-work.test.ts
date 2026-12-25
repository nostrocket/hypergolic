import assert from 'node:assert/strict';
import test from 'node:test';
import {BackgroundWork} from './background-work.ts';
import type {CloseState} from './close-check.ts';

function setup() {
  let next = 0;
  const work = new BackgroundWork(() => String(++next));
  const ready = (sessionId: string, generation = 'g-' + sessionId) => work.receive({type: 'ready', sessionId, generation});
  const asked = (sessionId: string): {id: string; generation: string} | null => JSON.parse(work.getSnapshot().get(sessionId) ?? 'null');
  const reply = (sessionId: string, state: CloseState, request = asked(sessionId)!) =>
    work.receive({type: 'close-check', sessionId, ...request, state});
  return {work, ready, asked, reply};
}

test('only loaded background napplets are asked, and each answer belongs to its own request', () => {
  const {work, ready, asked, reply} = setup();
  for (const id of ['a', 'b', 'c']) assert.equal(ready(id), false, 'The close check still needs this event');
  work.follow(new Set(['a', 'b']), 'b');
  assert.deepEqual([...work.getSnapshot().keys()], ['a']);
  const first = asked('a')!;
  assert.deepEqual(first, {id: 'idle-1', generation: 'g-a'});
  assert.equal(reply('a', 'clean', {...first, generation: 'old'}), true);
  assert.equal(work.answer('a'), null);
  assert.equal(reply('a', 'clean'), true);
  assert.deepEqual(work.answer('a'), {...first, state: 'clean'});
  assert.equal(asked('a'), null);
  assert.equal(reply('a', 'dirty', first), true);
  assert.equal(work.answer('a')?.state, 'clean', 'A repeated reply changes nothing');
  assert.equal(work.receive({type: 'close-check', sessionId: 'a', id: 'close-1', generation: 'g-a', state: 'dirty'}), false);
});

test('an answer lasts until the next one, and ends on focus, on a new document and on unloading', () => {
  const {work, ready, asked, reply} = setup();
  const both = new Set(['a', 'b']);
  ready('a'); ready('b');
  work.follow(both, 'b');
  reply('a', 'dirty');
  work.follow(both, 'b');
  assert.equal(work.answer('a')?.state, 'dirty');
  reply('a', 'clean');
  assert.equal(work.answer('a')?.state, 'clean');
  work.follow(both, 'a');
  assert.equal(work.answer('a'), null);
  work.follow(both, 'b');
  reply('a', 'clean');
  ready('a', 'g-new');
  assert.equal(work.answer('a'), null);
  assert.equal(asked('a')?.generation, 'g-new', 'A card that finishes loading in the background is asked at once');
  reply('a', 'unknown');
  work.follow(new Set(['b']), 'b');
  assert.equal(work.answer('a'), null);
  work.follow(both, 'b');
  assert.equal(asked('a'), null, 'An unloaded document is never asked again');
});

test('a stopped guest is known until it starts again', () => {
  const {work, ready, asked} = setup();
  ready('a');
  work.follow(new Set(['a']), null);
  assert.equal(work.receive({type: 'error', sessionId: 'a'}), false);
  assert.equal(work.stopped('a'), true);
  work.follow(new Set(['a']), null);
  assert.equal(asked('a'), null);
  ready('a', 'g-2');
  assert.equal(work.stopped('a'), false);
});
