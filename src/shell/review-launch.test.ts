import test from 'node:test';
import assert from 'node:assert/strict';
import {compactPublisher, formatNpub} from '../security/public-identity.ts';
import {becomesReady, device, hex, open} from '../../tests/review-screens/harness.mts';

const publisher = hex(5), eventId = hex(8);
const target = {publisher, eventId, appId: 'field-notes', requiredDomains: ['storage', 'dm'], optionalDomains: ['relay', 'keys'],
  unsupportedDomains: ['dm'], unsupportedOptionalDomains: ['keys'],
  metadata: {title: 'Field notes', description: '', reference: 'naddr1field', version: hex(6), htmlHash: hex(7)}};
function review(extra: object = {}) {
  const calls: string[] = [];
  return {calls, props: {target, changesAccess: true, ids: {review: 'review', approve: 'approve', cancel: 'cancel'},
    onAccept: () => calls.push('open'), onCancel: () => calls.push('cancel'), ...extra}};
}

test('the launch review shows the napplet, its publisher and all requested access', async t => {
  const screen = await open(t, 'PublishedLaunchReview', review({source: {label: 'Requested by Catalog'}}).props);
  const text = screen.text();
  for (const shown of ['Open Field notes?', 'Publisher · ' + compactPublisher(publisher), 'Requested by Catalog',
    'App storage\nSave data for this napplet', 'Direct messages\nUnavailable in Hypergolic. This access will not be granted',
    'This napplet can open with limited features.', 'Opening also grants available optional access.',
    'Unavailable optional access: Keyboard shortcuts.']) assert.ok(text.includes(shown), shown);

  assert.doesNotMatch(text, /Nostr relays/);
  await screen.press('Optional access');
  assert.match(screen.text(), /Nostr relays\nRead public events/);
  assert.ok(!text.includes(eventId));
  await screen.press('Technical details');
  for (const shown of [publisher, eventId, formatNpub(publisher), 'naddr1field', hex(6), hex(7), 'field-notes'])
    assert.ok(screen.text().includes(shown), shown);
});

test('the launch review waits before opening, and a different release must wait again', async t => {
  t.mock.timers.enable({apis: ['setTimeout']});
  const {calls, props} = review();
  const screen = await open(t, 'PublishedLaunchReview', props);
  await becomesReady(t, screen, 'Allow and open', () => calls.length);
  assert.equal(screen.announced(), 'Open Field notes?');
  await screen.update({...props, target: {...target, eventId: hex(9)}});
  await becomesReady(t, screen, 'Allow and open', () => calls.length);
  await screen.press('Allow and open');
  assert.deepEqual(calls, ['open']);
});

test('cancel and system back never open the napplet', async t => {
  const {calls, props} = review();
  const screen = await open(t, 'PublishedLaunchReview', props);
  await screen.press('Cancel');
  await screen.back();
  assert.deepEqual(calls, ['cancel', 'cancel']);
});

test('the button names what opening does', async t => {
  const {props} = review({changesAccess: false});
  const screen = await open(t, 'PublishedLaunchReview', props);
  assert.ok(screen.names().includes('Open'));
  assert.doesNotMatch(screen.text(), /saves the available access/);
  await screen.update({...props, readOnly: true, approveLabel: 'Open read-only'});
  assert.ok(screen.names().includes('Open read-only'));
  assert.doesNotMatch(screen.text(), /Required access/);
  await screen.update({...props, target: {...target, requiredDomains: [], optionalDomains: []}});
  assert.match(screen.text(), /No capabilities requested/);
});

test('large text keeps both launch decisions available', async t => {
  const {calls, props} = review();
  const screen = await open(t, 'PublishedLaunchReview', {...props, target: {...target, eventId: hex(9)}});
  device.window = {...device.window, fontScale: 2};
  await screen.update(props);
  await screen.press('Cancel');
  assert.deepEqual(calls, ['cancel']);
  assert.ok(screen.names().includes('Allow and open'));
});

test('the launch review asks which saved data to use and starts with the latest', async t => {
  t.mock.timers.enable({apis: ['setTimeout']});
  const answers: boolean[] = [];
  const {props} = review({changesAccess: false, savedData: {from: hex(4), bytes: 2048, ownBytes: 0}, onAccept: (own: boolean) => answers.push(own)});
  const screen = await open(t, 'PublishedLaunchReview', props);
  const latest = 'Use my latest data. 2.0 KB from the version you used before', empty = 'Start empty. The other version keeps its data';
  assert.deepEqual([screen.state(latest).checked, screen.state(empty).checked], [true, false]);
  await becomesReady(t, screen, 'Open', () => answers.length);
  await screen.press('Open');
  await screen.press(empty);
  assert.deepEqual([screen.state(latest).checked, screen.state(empty).checked], [false, true]);
  await screen.press('Open');
  assert.deepEqual(answers, [false, true]);
  await screen.update({...props, savedData: {from: hex(4), bytes: 2048, ownBytes: 512}});
  assert.match(screen.text(), /Use the older data\n512 B left from when you last used this version[\s\S]*Hypergolic keeps the copy you don’t choose\./);
  await screen.update({...props, savedData: undefined});
  assert.doesNotMatch(screen.text(), /Which saved data\?/);
});
