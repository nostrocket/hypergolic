import assert from 'node:assert/strict';
import test from 'node:test';
import {readReviewPerson, type ReviewPerson} from './profile-review-person.ts';

const key = 'cd'.repeat(32);
const image = {uri: 'data:image/png;base64,AAAA', cacheKey: 'local'};
const noop = () => {};
test('review resolves the exact key, bounds the signed display name and shows it before bounded artwork', async () => {
  const shown: ReviewPerson[] = [];
  const signal = new AbortController().signal;
  await readReviewPerson(key, {
    async readProfile(actual, received) {
      assert.equal(actual, key); assert.equal(received, signal);
      return {displayName: '  Mira\u202e\n Vale  ', name: 'different', picture: 'https://public.example/avatar'};
    },
    async readAvatar(url, received) {
      assert.equal(url, 'https://public.example/avatar'); assert.equal(received, signal);
      assert.deepEqual(shown, [{name: 'Mira Vale'}]); return image;
    },
  }, signal, noop, value => shown.push(value));
  assert.deepEqual(shown, [{name: 'Mira Vale'}, {name: 'Mira Vale', avatar: image.uri}]);
});

test('closed reviews discard late metadata and invalidated owners cannot attach a late portrait', async () => {
  const controller = new AbortController();
  const shown: ReviewPerson[] = [];
  await assert.rejects(readReviewPerson(key, {
    async readProfile() {controller.abort(); return {name: 'Old name', picture: 'https://public.example/avatar'};},
    async readAvatar() {return assert.fail('Must not begin a cancelled image read');}
  }, controller.signal, noop, value => shown.push(value)));
  assert.equal(shown.length, 0);
  let current = true;
  await assert.rejects(readReviewPerson(key, {
    async readProfile() {return {name: 'Current', picture: 'https://public.example/avatar'};},
    async readAvatar() {current = false; return image;},
  }, new AbortController().signal, () => assert.ok(current), value => shown.push(value)));
  assert.deepEqual(shown, [{name: 'Current'}]);
});

test('missing metadata leaves the key fallback, and image failure keeps a bounded name', async () => {
  const shown: ReviewPerson[] = [];
  const unavailable = async () => {throw Error('Image unavailable');};
  const signal = new AbortController().signal;
  await readReviewPerson(key, {async readProfile() {return null;}, readAvatar: unavailable}, signal, noop, value => shown.push(value));
  assert.equal(shown.length, 0);
  await assert.rejects(readReviewPerson(key, {async readProfile() {return {name: 'a'.repeat(180), picture: 'https://public.example/avatar'};}, readAvatar: unavailable},
    signal, noop, value => shown.push(value)));
  assert.deepEqual(shown, [{name: 'a'.repeat(128)}]);
});
