import test from 'node:test';
import assert from 'node:assert/strict';
import {RoutingReviewService, type RoutingDecision, type RoutingReviewRequest} from '../routing/routing-review.ts';
import type {CatalogHandler} from '../routing/routing-catalog.ts';
import type {NativeRegistration} from '../runtime/capability-protocol.ts';
import {compactPublisher, formatNpub} from '../security/public-identity.ts';
import {artifact} from '../../tests/routing/fixtures.ts';
import {becomesReady, device, hex, open} from '../../tests/review-screens/harness.mts';

const origin: NativeRegistration = {user: hex(1), epoch: 0, publisher: hex(3), appId: 'caller', version: hex(4), sessionId: 'caller-view',
  generation: 'caller', instanceId: 'caller-view', fixture: 'published', domains: ['inc']};
const metadata = {title: 'Field notes', description: '', reference: 'naddr1field', version: hex(6), htmlHash: hex(7)};
const consent = {user: origin.user, publisher: hex(5), appId: 'field-notes', eventId: hex(8), metadata,
  domains: ['relay', 'storage'], unsupportedDomains: ['dm'], optionalDomains: ['keys'], unsupportedOptionalDomains: []};
const target = {publisher: hex(5), appId: 'field-notes', eventId: hex(8), version: hex(6), metadata,
  requiredDomains: ['storage'], optionalDomains: [], unsupportedDomains: [], unsupportedOptionalDomains: []};
const published: RoutingReviewRequest = {kind: 'published-open', origin, target, changesAccess: true, legacyReadOnlyAvailable: true,
  source: {id: 'caller-view', title: 'Catalog', publisher: origin.publisher, appId: 'caller', version: hex(4), source: 'published'}};
const update: Extract<RoutingReviewRequest, {kind: 'published-update'}> = {kind: 'published-update', origin,
  session: {id: 'notes', title: 'Field notes', publisher: hex(5), appId: 'field-notes', version: hex(6), source: 'published'},
  update: {publisher: hex(5), appId: 'field-notes', previousEventId: hex(8), nextEventId: hex(9), previousVersion: hex(6), nextVersion: hex(10),
    previousDomains: ['storage'], previousOptionalDomains: [], domains: ['storage'], optionalDomains: []}};

async function handler(seed: number, title: string): Promise<CatalogHandler> {
  const {manifest} = await artifact(seed, 'handler-' + seed);
  return {publisher: manifest.pubkey, appId: 'handler-' + seed, eventId: manifest.eventId, version: manifest.aggregateHash, title, roles: [], manifest};
}
function ask(service: RoutingReviewService, request: RoutingReviewRequest) {
  const answers: RoutingDecision[] = [];
  void service.ask(request, () => {}, () => true).then(answer => { answers.push(answer); });
  return answers;
}

const reviews: readonly (readonly [RoutingReviewRequest, string, string, readonly string[]])[] = [
  [{kind: 'topic', origin, topic: 'room/one'}, 'Allow this topic', 'Cancel',
    ['Allow this topic?', 'caller', formatNpub(origin.publisher), 'Exact topic\nroom/one']],
  [{kind: 'channel', origin, peer: {...origin, appId: 'peer', publisher: hex(5), generation: 'peer'}}, 'Open channel once', 'Cancel',
    ['Open this channel?', 'Channel peer\npeer\n' + formatNpub(hex(5)), 'Every new channel needs approval.']],
  [{kind: 'permissions', origin, consent}, 'Allow capabilities', 'Cancel',
    ['Allow handler capabilities?', 'Handler\nfield-notes\n' + formatNpub(hex(5)), 'Required capabilities\nrelay, storage',
      'Optional capabilities\nkeys', 'Unavailable required capabilities: dm.']],
  [{kind: 'discover', origin, convention: 'napplet:map/open'}, 'Open Discover', 'Cancel', ['No compatible napplet', 'napplet:map/open']],
  [published, 'Allow and open', 'Cancel', ['Open Field notes?', 'Requested by Catalog', 'Publisher · ' + compactPublisher(hex(5)), 'App storage']],
  [update, 'Update', 'Later', ['Update Field notes?', 'No changes to requested access.', compactPublisher(hex(5))]],
];
for (const [request, approve, refuse, shown] of reviews) {
  test(`the ${request.kind} review shows its request, waits, then answers it once`, async t => {
    t.mock.timers.enable({apis: ['setTimeout']});
    const service = new RoutingReviewService();
    t.after(() => service.cancelAll());
    const approved = ask(service, request);
    const screen = await open(t, 'RoutingReview', {service});
    for (const text of shown) assert.ok(screen.text().includes(text), text);
    await becomesReady(t, screen, approve, () => approved.length);
    await screen.press(approve);
    assert.deepEqual(approved.map(answer => answer.allow), [true]);
    assert.equal(screen.text(), '');

    const refused = await screen.run(() => ask(service, request));
    await screen.press(refuse);
    assert.deepEqual(refused, [{allow: false}]);

    const left = await screen.run(() => ask(service, request));
    await screen.back();
    assert.deepEqual(left, [{allow: false}]);
  });
}

const savedData = {from: hex(4), bytes: 2048, ownBytes: 0};
for (const [request, approve, other] of [
  [{kind: 'permissions', origin, consent: {...consent, savedData, accessGranted: true}}, 'Open', 'Start empty. The other version keeps its data'],
  [{...published, changesAccess: false, savedData}, 'Open', 'Start empty. The other version keeps its data'],
  [{...update, update: {...update.update, savedData: {...savedData, ownBytes: 512}}}, 'Update', 'Use the older data. 512 B left from when you last used this version'],
] satisfies [RoutingReviewRequest, string, string][]) {
  test(`the ${request.kind} review reports which saved data was chosen`, async t => {
    t.mock.timers.enable({apis: ['setTimeout']});
    const service = new RoutingReviewService();
    t.after(() => service.cancelAll());
    const latest = ask(service, request);
    const screen = await open(t, 'RoutingReview', {service});
    assert.doesNotMatch(screen.text(), /Allow handler capabilities|Hypergolic saves available access/);
    await becomesReady(t, screen, approve, () => latest.length);
    await screen.press(approve);
    assert.deepEqual(latest, [{allow: true}]);
    const own = await screen.run(() => ask(service, request));
    await screen.show();
    await screen.act(() => t.mock.timers.tick(700));
    await screen.press(other);
    await screen.press(approve);
    assert.deepEqual(own, [{allow: true, ownData: true}]);
  });
}

test('an update from a link reports whether to keep saved secrets', async t => {
  t.mock.timers.enable({apis: ['setTimeout']});
  const service = new RoutingReviewService();
  t.after(() => service.cancelAll());
  const answers = ask(service, {...update, update: {...update.update, settings: {secrets: ['["token"]']}}});
  const screen = await open(t, 'RoutingReview', {service});
  await becomesReady(t, screen, 'Update', () => answers.length);
  await screen.press('Give them to the new version. token');
  await screen.press('Update');
  assert.deepEqual(answers, [{allow: true, keepSecrets: true}]);
});

test('choosing a handler is required, and the choice and default are the ones reported', async t => {
  t.mock.timers.enable({apis: ['setTimeout']});
  const service = new RoutingReviewService();
  t.after(() => service.cancelAll());
  const [first, second] = [await handler(9, 'First editor'), await handler(10, 'Second editor')];
  const request: RoutingReviewRequest = {kind: 'intent', origin, candidates: [first, second], selected: null, newInstance: false,
    request: {archetype: 'note', action: 'edit', convention: 'napplet:note/edit', payload: {text: 'draft'}}};
  const answers = ask(service, request);
  const screen = await open(t, 'RoutingReview', {service});
  assert.match(screen.text(), /Choose a handler[\s\S]*note \/ edit[\s\S]*"text": "draft"/);
  await screen.show();
  await screen.act(() => t.mock.timers.tick(700));
  assert.equal(screen.disabled('Approve dispatch'), true);

  const option = (value: CatalogHandler, state: string) => [value.title, formatNpub(value.publisher), state].join('\n');
  await screen.press(option(first, 'Choose this handler'));
  await screen.press('Use this napplet by default for note');
  // Changing the handler clears a default that was chosen for the previous one.
  await screen.press(option(second, 'Choose this handler'));
  assert.equal(screen.state('Use this napplet by default for note').checked, false);
  assert.equal(screen.state(option(second, 'Selected')).selected, true);
  await screen.press('Use this napplet by default for note');
  await screen.press('Approve dispatch');
  assert.equal(answers.length, 1);
  assert.equal(answers[0]!.selected, second);
  assert.equal(answers[0]!.remember, true);
});

test('a profile request names the target and keeps the full payload one tap away', async t => {
  t.mock.timers.enable({apis: ['setTimeout']});
  const service = new RoutingReviewService();
  t.after(() => service.cancelAll());
  const selected = await handler(9, 'Profiles'), person = hex(12);
  const answers = ask(service, {kind: 'intent', origin, candidates: [selected], selected, newInstance: false,
    request: {archetype: 'profile', action: 'open', convention: 'napplet:profile/open', payload: {pubkey: person}}});
  const screen = await open(t, 'RoutingReview', {service});
  assert.match(screen.text(), /View this profile\?/);
  assert.ok(screen.text().includes(`${compactPublisher(person)} · Open in handler-9`));
  assert.ok(!screen.text().includes(person));
  await screen.press('View request details');
  assert.ok(screen.text().includes('Profile address shared\n' + formatNpub(person)));
  assert.ok(screen.text().includes(`"pubkey": "${person}"`));
  assert.equal(screen.focused(), null);
  await screen.show();
  assert.equal(screen.focused(), 'Stay here');
  await screen.press('Stay here');
  assert.deepEqual(answers, [{allow: false}]);
});

test('read-only opening is reported only when the user picks it', async t => {
  t.mock.timers.enable({apis: ['setTimeout']});
  const service = new RoutingReviewService();
  t.after(() => service.cancelAll());
  const answers = ask(service, published);
  const screen = await open(t, 'RoutingReview', {service});
  await screen.show();
  await screen.act(() => t.mock.timers.tick(700));
  await screen.press('Use legacy read-only mode');
  assert.match(screen.text(), /Declared capability access is not granted\./);
  assert.doesNotMatch(screen.text(), /App storage/);
  await screen.press('Open read-only');
  assert.deepEqual(answers, [{allow: true, legacyReadOnly: true}]);
});

test('leaving the app or blocking the shell refuses every waiting routing request', async t => {
  const service = new RoutingReviewService();
  const topic: RoutingReviewRequest = {kind: 'topic', origin, topic: 'room/one'};
  const screen = await open(t, 'RoutingReview', {service});
  const left = await screen.run(() => [ask(service, topic), ask(service, topic)]);
  assert.match(screen.text(), /Allow this topic\?/);
  await screen.act(() => device.setAppState('background'));
  assert.deepEqual(left, [[{allow: false}], [{allow: false}]]);
  assert.equal(screen.text(), '');

  const blocked = await screen.run(() => ask(service, topic));
  await screen.update({service, blocked: true});
  assert.deepEqual(blocked, [{allow: false}]);
  assert.equal(screen.text(), '');
});
