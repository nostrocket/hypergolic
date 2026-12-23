import test from 'node:test';
import assert from 'node:assert/strict';
import type {NappletConsentReview} from '../napplets/first-open-consent.ts';
import type {PublishedUpdateReview, PublishedUpdateStage} from '../napplets/published-session.ts';
import {compactPublisher} from '../security/public-identity.ts';
import type {NappletDescriptor} from './workspace.ts';
import {becomesReady, hex, open} from '../../tests/review-screens/harness.mts';

const publisher = hex(5);
const session: NappletDescriptor = {id: 'notes', title: 'Field notes', publisher, appId: 'field-notes', version: hex(6), source: 'published', eventId: hex(8)};
const request: PublishedUpdateReview = {publisher, appId: 'field-notes', previousEventId: hex(8), nextEventId: hex(9), previousVersion: hex(6), nextVersion: hex(10),
  currentRelease: {publishedAt: 1_700_000_000, version: '1.0'}, proposedRelease: {publishedAt: 1_700_100_000, version: '1.1', notes: 'Adds drafts.'},
  previousDomains: ['storage', 'link'], previousOptionalDomains: [], domains: ['relay', 'storage'], optionalDomains: ['dm']};
const consent: NappletConsentReview = {user: hex(1), publisher, appId: 'field-notes', eventId: hex(9), domains: ['relay', 'storage'], optionalDomains: ['dm'],
  unsupportedDomains: [], unsupportedOptionalDomains: ['dm'],
  metadata: {title: 'Field notes', description: '', reference: 'naddr1field', version: hex(10), htmlHash: hex(11)}};

test('the update review shows both versions, the notes and every access change', async t => {
  const screen = await open(t, 'UpdateVersionReview', {title: 'Field notes', sessionId: 'notes', request, decide() {}});
  const text = screen.text();
  for (const shown of ['Update Field notes?', 'Publisher · ' + compactPublisher(publisher), 'Current version\n1.0', 'New version\n1.1', 'What’s new\nAdds drafts.',
    'Now required · Nostr relays', 'Now optional · Direct messages', 'Removed · Open links', 'Optional access unavailable · dm'])
    assert.ok(text.includes(shown), shown);
  await screen.press('Requested permissions');
  assert.match(screen.text(), /App storage · Required[\s\S]*Direct messages · Optional/);
  await screen.press('Technical details');
  for (const shown of [publisher, hex(8), hex(9)]) assert.ok(screen.text().includes(shown), shown);
});

test('the update review warns when the release changed, uses an old format or came from nearby', async t => {
  const screen = await open(t, 'UpdateVersionReview', {title: 'Field notes', sessionId: 'notes', decide() {},
    request: {...request, changedCandidate: true, legacyManifest: true, neighborhood: 'Kitchen'}});
  assert.match(screen.text(), /The release changed\. Review this version before updating\./);
  assert.match(screen.text(), /This release uses an older publication format\./);
  assert.match(screen.text(), /Received through Kitchen/);
});

test('the update review says when the current version can read private messages', async t => {
  const line = 'Can read your private messages now. The new version will have to ask.';
  const screen = await open(t, 'UpdateVersionReview', {title: 'Field notes', sessionId: 'notes', decide() {}, request});
  assert.ok(!screen.text().includes(line));
  await screen.update({title: 'Field notes', sessionId: 'notes', decide() {}, request: {...request, readsMessages: true}});
  assert.ok(screen.text().includes(line));
});

test('the update review says what happens to saved data and asks when the new version already holds some', async t => {
  t.mock.timers.enable({apis: ['setTimeout']});
  const decisions: unknown[] = [];
  const props = {title: 'Field notes', sessionId: 'notes', decide: (value: unknown) => decisions.push(value)};
  const screen = await open(t, 'UpdateVersionReview', {...props, request});
  assert.match(screen.text(), /Saved data is copied to the new version\. Updating closes/);
  await screen.update({...props, request: {...request, savedData: {from: hex(6), bytes: 2048, ownBytes: 512}}});
  assert.doesNotMatch(screen.text(), /Saved data is copied/);
  const latest = 'Use my latest data. 2.0 KB in your current version', older = 'Use the older data. 512 B left from when you last used this version';
  assert.deepEqual([screen.state(latest).checked, screen.state(older).checked], [true, false]);
  await becomesReady(t, screen, 'Update', () => decisions.length);
  await screen.press('Update');
  await screen.press(older);
  await screen.press('Update');
  assert.deepEqual(decisions, [true, {ownData: true}]);
});

test('the update review carries settings over and hands on saved secrets only when asked', async t => {
  t.mock.timers.enable({apis: ['setTimeout']});
  const decisions: unknown[] = [];
  const props = {title: 'Field notes', sessionId: 'notes', decide: (value: unknown) => decisions.push(value)};
  const screen = await open(t, 'UpdateVersionReview', {...props, request: {...request, settings: {secrets: []}}});
  assert.match(screen.text(), /Saved data and napplet settings are copied to the new version\./);
  assert.doesNotMatch(screen.text(), /Saved secrets/);
  await screen.update({...props, request: {...request, settings: 'unreadable'}});
  assert.match(screen.text(), /Your settings for this napplet can’t be read\. The new version starts with its defaults\./);
  assert.doesNotMatch(screen.text(), /napplet settings are copied/);
  const savedData = {from: hex(6), bytes: 2048, ownBytes: 512}, settings = {secrets: ['["apiKey"]', '["mail","password"]']};
  await screen.update({...props, request: {...request, savedData, settings}});
  const keep = 'Give them to the new version. apiKey, mail.password';
  assert.equal(screen.state(keep).checked, false);
  assert.match(screen.text(), /You’ll need to enter them again after updating\./);
  assert.match(screen.text(), /Napplet settings are copied to the new version\./);
  await becomesReady(t, screen, 'Update', () => decisions.length);
  await screen.press('Update');
  await screen.press(keep);
  assert.equal(screen.state(keep).checked, true);
  await screen.press('Update');
  await screen.press('Use the older data. 512 B left from when you last used this version');
  await screen.press('Update');
  assert.deepEqual(decisions, [true, {keepSecrets: true}, {ownData: true, keepSecrets: true}]);
  // A newer release needs its own answer.
  await screen.update({...props, request: {...request, nextEventId: hex(12), settings}});
  assert.equal(screen.state(keep).checked, false);
});

test('long release notes open in full', async t => {
  const notes = 'Fixes. '.repeat(40) + 'Last line.';
  const screen = await open(t, 'UpdateVersionReview', {title: 'Field notes', sessionId: 'notes', decide() {},
    request: {...request, proposedRelease: {publishedAt: 1, version: '1.1', notes}}});
  await screen.press('Read full release notes');
  assert.ok(screen.names().includes('Show less'));
  assert.ok(screen.text().includes('Last line.'));
});

test('the access review lists the permissions an update would receive', async t => {
  const screen = await open(t, 'UpdateAccessReview', {sessionId: 'notes', request: consent, decide() {}});
  for (const shown of ['Allow changed access?', `field-notes · ${compactPublisher(publisher)}`, 'Nostr relays · Required', 'App storage · Required',
    'Direct messages · Optional', 'Updating also grants available optional access.']) assert.ok(screen.text().includes(shown), shown);
});

for (const [screenName, props, accept] of [['UpdateVersionReview', {title: 'Field notes', request}, 'Update'],
  ['UpdateAccessReview', {request: consent}, 'Allow and update']] as const) {
  test(`${screenName} waits before accepting; Later and system back refuse at once`, async t => {
    t.mock.timers.enable({apis: ['setTimeout']});
    const decisions: boolean[] = [];
    const screen = await open(t, screenName, {...props, sessionId: 'notes', decide: (value: boolean) => decisions.push(value)});
    await screen.press('Later');
    await screen.back();
    assert.deepEqual(decisions, [false, false]);
    await becomesReady(t, screen, accept, () => decisions.length);
    await screen.press(accept);
    assert.deepEqual(decisions, [false, false, true]);
  });
}

/** Stands in for the update service: asks both questions and installs only after two approvals. */
function updater() {
  const steps: string[] = [];
  const check = async (selected: NappletDescriptor, signal: AbortSignal, reviewUpdate: (value: PublishedUpdateReview) => Promise<boolean>,
    reviewConsent: (value: NappletConsentReview) => Promise<boolean>, _nearby?: boolean, _source?: string, _expected?: string,
    progress?: (stage: PublishedUpdateStage) => void) => {
    steps.push('check ' + selected.id);
    signal.addEventListener('abort', () => steps.push('aborted'));
    progress?.('review');
    if (!await reviewUpdate(request)) { steps.push('update refused'); throw Error('refused'); }
    if (!await reviewConsent(consent)) { steps.push('access refused'); throw Error('refused'); }
    steps.push('installed');
    return true;
  };
  return {steps, props: {session, check}};
}

test('an update installs only after both the release and its changed access are approved', async t => {
  t.mock.timers.enable({apis: ['setTimeout']});
  const {steps, props} = updater();
  const screen = await open(t, 'UpdatePublishedNapplet', props);
  assert.deepEqual(steps, []);
  await screen.press('Check for update');
  for (const [title, accept] of [[/Update Field notes\?/, 'Update'], [/Allow changed access\?/, 'Allow and update']] as const) {
    assert.match(screen.text(), title);
    await becomesReady(t, screen, accept, () => steps.length);
    await screen.press(accept);
  }
  assert.deepEqual(steps, ['check notes', 'installed']);
  assert.deepEqual(screen.names(), ['Check for update']);
});

for (const stage of ['update', 'access'] as const) {
  test(`choosing Later at the ${stage} review keeps the current version and says so`, async t => {
    t.mock.timers.enable({apis: ['setTimeout']});
    const {steps, props} = updater();
    const screen = await open(t, 'UpdatePublishedNapplet', props);
    await screen.press('Check for update');
    if (stage === 'access') {
      await screen.show();
      await screen.act(() => t.mock.timers.tick(700));
      await screen.press('Update');
    }
    await screen.press('Later');
    assert.deepEqual(steps, ['check notes', stage + ' refused']);
    assert.match(screen.text(), /Update postponed\. Your current version is still selected\./);
    assert.equal(screen.disabled('Check for update'), false);
  });
}
