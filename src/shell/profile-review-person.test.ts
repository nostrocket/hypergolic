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

test('a saved name is visibly stale and cannot supply an avatar when refresh yields nothing', async () => {
  const shown: ReviewPerson[] = [];
  await readReviewPerson(key, {
    async readProfile(_user, _signal, _active, preview) {
      preview?.({displayName: '  Saved\u202e name  ', picture: 'https://old.example/avatar'});
      return null;
    },
    async readAvatar() {return assert.fail('Saved portraits must not be fetched');},
  }, new AbortController().signal, noop, value => shown.push(value));
  assert.deepEqual(shown, [{name: 'Saved name', saved: true}]);
});

test('a fresh profile replaces a saved name before its portrait and respects an empty name', async () => {
  const shown: ReviewPerson[] = [];
  await readReviewPerson(key, {
    async readProfile(_user, _signal, _active, preview) {
      preview?.({name: 'Old name', picture: 'https://old.example/avatar'});
      return {picture: 'https://fresh.example/avatar'};
    },
    async readAvatar(url) {
      assert.equal(url, 'https://fresh.example/avatar');
      assert.deepEqual(shown, [{name: 'Old name', saved: true}, {name: ''}]);
      return image;
    },
  }, new AbortController().signal, noop, value => shown.push(value));
  assert.deepEqual(shown, [{name: 'Old name', saved: true}, {name: ''}, {name: '', avatar: image.uri}]);
});

test('launch review can show an updated publisher name without fetching their avatar', async () => {
  const shown: ReviewPerson[] = [];
  await readReviewPerson(key, {
    async readProfile() {return {name: 'Publisher', picture: 'https://publisher.example/pixel'};},
    async readAvatar() {return assert.fail('The launch review cannot fetch publisher avatars');},
  }, new AbortController().signal, noop, value => shown.push(value), false);
  assert.deepEqual(shown, [{name: 'Publisher'}]);
});

test('revoked and late preview callbacks cannot update a review', async () => {
  const shown: ReviewPerson[] = [];
  const controller = new AbortController();
  let late: (() => void) | undefined;
  await assert.rejects(readReviewPerson(key, {
    async readProfile(_user, _signal, _active, preview) {
      late = () => preview?.({name: 'Late'});
      controller.abort();
      late();
      return {name: 'Revoked', picture: 'https://public.example/avatar'};
    },
    async readAvatar() {return assert.fail('No avatar after revocation');},
  }, controller.signal, noop, value => shown.push(value)));
  late?.();
  assert.deepEqual(shown, []);
});
