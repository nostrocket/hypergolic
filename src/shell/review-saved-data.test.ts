import test from 'node:test';
import assert from 'node:assert/strict';
import type {SavedDataService, SavedNapplet} from '../napplets/saved-data.ts';
import {compactPublisher} from '../security/public-identity.ts';
import {hex, open} from '../../tests/review-screens/harness.mts';

const notes: SavedNapplet = {publisher: hex(2), appId: 'field-notes', title: 'Field notes', bytes: 24_800, openCards: 0, builtIn: false};
const chess: SavedNapplet = {publisher: hex(3), appId: 'chess', title: 'Chess', bytes: 0, openCards: 2, builtIn: false};

test('Saved data shows sizes, asks before deleting and reports the result', async t => {
  const calls: string[] = [];
  let rows = [notes, chess], fails = true;
  const service: SavedDataService = {
    list: async () => rows,
    async remove(row) {
      calls.push(row.appId);
      if (fails) throw new Error('TEST');
      return rows = [chess];
    },
  };
  const screen = await open(t, 'SavedDataSettings', {service});
  const text = screen.text();
  for (const shown of ['24.2 KB · ' + compactPublisher(hex(2)), 'Settings only · ' + compactPublisher(hex(3)), 'An update keeps one previous copy',
    'Close this napplet’s open cards to remove its data.']) assert.ok(text.includes(shown), shown);
  assert.equal(screen.disabled('Remove data for Chess'), true);

  await screen.press('Remove data for Field notes');
  assert.match(screen.text(), /Permanently delete everything Field notes saved for this identity, including files and settings\? Its permissions, offline audio and Home shortcut stay\./);
  await screen.press('Keep data for Field notes');
  assert.deepEqual(calls, []);
  await screen.press('Remove data for Field notes');
  await screen.press('Permanently delete data for Field notes');
  assert.match(screen.text(), /The data may not be fully removed\. Try again\./);
  fails = false;
  await screen.press('Permanently delete data for Field notes');
  assert.match(screen.text(), /Data removed for Field notes\./);
  assert.ok(!screen.names().includes('Remove data for Field notes'));
  assert.deepEqual(calls, ['field-notes', 'field-notes']);
});

test('Saved data never shows a public key for a built-in napplet', async t => {
  const lab: SavedNapplet = {publisher: hex(255), appId: 'state-lab', title: 'State Lab', bytes: 17, openCards: 1, builtIn: true};
  const screen = await open(t, 'SavedDataSettings', {service: {list: async () => [lab]}});
  assert.match(screen.text(), /17 B · Included with Hypergolic/);
  assert.ok(!screen.text().includes(compactPublisher(hex(255))));
  assert.equal(screen.disabled('Remove data for State Lab'), true);
});

test('Saved data says when there is nothing and when it cannot be read', async t => {
  const empty = await open(t, 'SavedDataSettings', {service: {list: async () => []}});
  assert.match(empty.text(), /No napplet has saved anything for this identity\./);
  await empty.update({service: {list: async () => { throw new Error('TEST'); }}});
  assert.match(empty.text(), /Saved data is unavailable\. Reopen Settings to try again\./);
});

test('deleting an identity says that its napplet data is deleted too, and what stays', async t => {
  const calls: string[] = [];
  let confirmed = false;
  const session = {}, props = {review: {pubkey: hex(4), session}, npub: 'npub1test', busy: false, onClose: () => calls.push('close'),
    transition: {deleteInactive: async (pubkey: string) => { calls.push(pubkey); }}, actions: {isDeletionAvailable: async () => true, confirmDevice: async () => confirmed, endSettings() {}}};
  const screen = await open(t, 'DeleteIdentity', props);
  assert.match(screen.text(), /permanently deletes this account’s local key, saved signer connections and napplet data from this device/);
  assert.match(screen.text(), /includes saved files, settings and permissions, but not offline audio/);
  await screen.press('Keep identity');
  assert.deepEqual(calls, ['close']);
  await screen.press('Authenticate and delete');
  assert.deepEqual(calls, ['close', 'close']);
  confirmed = true;
  await screen.press('Authenticate and delete');
  assert.deepEqual(calls, ['close', 'close', hex(4), 'close']);
});
