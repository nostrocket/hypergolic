import assert from 'node:assert/strict';
import test from 'node:test';
import {createDisplayPreferences} from './display-preferences.ts';
import {isFullWidthPortrait} from './workspace-activity.ts';

test('only a focused portrait napplet can reclaim both side gutters', () => {
  const portrait = {width: 390, height: 844};
  const card = {focusedId: 'live', overview: false};
  assert.equal(isFullWidthPortrait(card, portrait, true), true);
  assert.equal(isFullWidthPortrait(card, portrait, false), false);
  assert.equal(isFullWidthPortrait({...card, home: true}, portrait, true), false);
  assert.equal(isFullWidthPortrait({...card, overview: true}, portrait, true), false);
  assert.equal(isFullWidthPortrait({...card, focusedId: null}, portrait, true), false);
  for (const window of [{width: 844, height: 390}, {width: 390, height: 390}, {width: 0, height: 844}]) {
    assert.equal(isFullWidthPortrait(card, window, true), false);
  }
});

test('portrait defaults to full width before and after the first read, even if storage is unavailable', async () => {
  for (const unavailable of [false, true]) {
    const store = createDisplayPreferences({
      async getItemAsync() { if (unavailable) throw Error('offline'); return null; },
      async setItemAsync() { assert.fail('reading the default should not persist a choice'); },
    });
    assert.equal(store.getSnapshot().fullWidth, true);
    await new Promise<void>(resolve => {
      const unsubscribe = store.subscribe(() => { unsubscribe(); resolve(); });
    });
    assert.equal(store.getSnapshot().fullWidth, true);
    assert.equal(Boolean(store.getSnapshot().error), unavailable);
  }
});

test('a device-wide setting survives a fresh store, retains the saved value on failure, and can be restored', async () => {
  const values = new Map<string,string>();
  let fail = false;
  const storage = {async getItemAsync(key: string) { return values.get(key) ?? null; },
    async setItemAsync(key: string, value: string) {
      if (fail) throw Error('offline');
      values.set(key,value);
    }};
  async function open() {
    const store = createDisplayPreferences(storage);
    await new Promise<void>(resolve => {
      const unsubscribe = store.subscribe(() => { unsubscribe(); resolve(); });
    });
    return store;
  }
  const first = await open();
  await first.setFullWidth(false);
  const reopened = await open();
  assert.equal(reopened.getSnapshot().fullWidth, false);
  fail = true;
  await reopened.setFullWidth(true);
  assert.equal(reopened.getSnapshot().fullWidth, false);
  assert.ok(reopened.getSnapshot().error);
  fail = false;
  await reopened.setFullWidth(true);
  assert.equal(values.get('full-width-portrait'), 'on');
  assert.equal((await open()).getSnapshot().fullWidth, true);
});
