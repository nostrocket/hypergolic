import assert from 'node:assert/strict';
import test from 'node:test';
import {captureEventSnapshot} from '../security/event-snapshot.ts';
import {reviewTextPage, signingReviewText} from './review-text-page.ts';

test('all approval pages reconstruct the exact content without splitting a surrogate pair', () => {
  const content = 'x'.repeat(4095) + '🌱' + 'y'.repeat(4095) + '🌿';
  const pages = Array.from({length: reviewTextPage(content, 0).count}, (_, index) => reviewTextPage(content, index).text);
  assert.equal(pages.length, 3);
  assert.equal(pages[0], 'x'.repeat(4095));
  assert.equal(pages.join(''), content);
  assert.ok(pages.every(page => new TextDecoder().decode(new TextEncoder().encode(page)) === page && page.length <= 4097));
  assert.deepEqual(reviewTextPage('', 1), {index: 0, count: 1, text: ''});
  assert.equal(reviewTextPage(content, 200).text, pages.at(-1));
});

test('signing review shows direction controls and preserves the event bytes and hash', () => {
  const controls = '\u061C\u200E\u200F\u202A\u202B\u202C\u202D\u202E\u2066\u2067\u2068\u2069';
  const mixed = 'مرحبا שלום London';
  const literal = '\\u200F';
  const event = {kind: 1, created_at: 1, content: mixed + literal + controls, tags: [['t', mixed + '\u200F']]};
  const pubkey = '1'.repeat(64), relays = ['wss://relay.damus.io'];
  const snapshot = captureEventSnapshot(event, pubkey, relays);
  const before = JSON.stringify(snapshot.event);
  const details = reviewTextPage(before, 0, 'json').text;
  const expectedMarkers = Array.from(controls, char => '\\u' + char.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')).join('');
  assert.equal(signingReviewText(snapshot.event.content), mixed + '\\\\u200F' + expectedMarkers);
  assert.ok(details.includes(mixed + '\\\\u200F' + expectedMarkers));
  assert.ok(details.includes(mixed + '\\u200F"'));
  assert.deepEqual(JSON.parse(details), event);
  assert.equal(JSON.stringify(snapshot.event), before);
  assert.equal(captureEventSnapshot(JSON.parse(details), pubkey, relays).hash, snapshot.hash);
});

test('page edges keep a control marker and a literal JSON backslash pair intact', () => {
  const prefix = 'x'.repeat(4095);
  const plain = prefix + '\u200F' + 'שלום';
  assert.equal(reviewTextPage(plain, 0).text, prefix + '\\u200F');
  assert.equal(reviewTextPage(plain, 1).text, 'שלום');
  const encoded = prefix + '\\\\u200F';
  assert.equal(reviewTextPage(encoded, 0, 'json').text, prefix);
  assert.equal(reviewTextPage(encoded, 1, 'json').text, '\\\\u200F');
});
