import test from 'node:test';
import assert from 'node:assert/strict';
import {finalizeEvent, getPublicKey} from 'nostr-tools/pure';
import {VaultError} from '../security/identity-vault-model.ts';
import {ApprovalService, type EffectAuthority, type ApprovalItem, type ApprovalOrigin, type NativeApprovalLease, type NativeApprovalLeasePort} from '../security/approval-service.ts';
import {captureEventSnapshot} from '../security/event-snapshot.ts';
import {captureOutboxPublicationReceipt} from '../outbox/publication-receipt.ts';
import {compactPublisher, formatNpub} from '../security/public-identity.ts';
import {compareLists, listEntries} from '../lists/list-replacement.ts';
import {becomesReady, device, hex, open} from '../../tests/review-screens/harness.mts';

const APPROVE = 'Continue to signer', DECLINE = 'Decline', PAUSE = 'Decline and pause reviews';
const user = hex(0x22), publisher = hex(0x11);
const origin = {sessionId: 'notes-view', generation: 'one', epoch: 1, user, publisher, appId: 'notes', version: hex(0x44), instanceId: 'one'};
type Template = {kind?: number; content?: string; tags?: string[][]};
const snapshot = ({kind = 1, content = 'Meet at noon', tags = []}: Template = {}) =>
  captureEventSnapshot({kind, content, tags, created_at: 1_700_000_000}, user, ['wss://one.example.org', 'wss://two.example.org']);
const item = (template?: Template, extra: Partial<ApprovalItem> = {}): ApprovalItem => ({id: 'request-1', origin, event: snapshot(template), ...extra});

function sheet(value: ApprovalItem | null, extra: object = {}) {
  const calls: unknown[][] = [];
  const props = {item: value, nappletTitle: 'Field notes', busy: false, error: null,
    onApprove: (...args: unknown[]) => calls.push(['approve', ...args]),
    onReject: (...args: unknown[]) => calls.push(['decline', ...args]),
    onDismiss: (...args: unknown[]) => calls.push(['pause', ...args]), ...extra};
  return {calls, props};
}

test('the signing sheet shows what will be signed, by whom, for whom and where it goes', async t => {
  const request = item({content: 'Meet at noon \u202egnp.exe', tags: [['t', 'plans']]});
  const screen = await open(t, 'ApprovalSheet', sheet(request, {accountName: 'Matt'}).props);
  const text = screen.text();
  for (const shown of ['Publish a note', 'Requested by Field notes', formatNpub(user), 'Meet at noon \\u202Egnp.exe',
    'wss://one.example.org/\nwss://two.example.org/', 'Signing as\nMatt\n' + formatNpub(user), 'Event kind 1 · 1 tag', publisher, formatNpub(publisher)]) assert.ok(text.includes(shown), shown);
  assert.ok(!text.includes('\u202e'));

  assert.ok(!text.includes(request.event.hash));
  await screen.press('Show exact event');
  assert.ok(screen.text().includes(request.event.hash));
  assert.match(screen.text(), /"plans"/);
  await screen.press('Hide exact event');
  assert.ok(!screen.text().includes(request.event.hash));
});

test('the signing sheet arms Continue only after it has been visible, and starts on Decline', async t => {
  t.mock.timers.enable({apis: ['setTimeout']});
  const {calls, props} = sheet(item());
  const screen = await open(t, 'ApprovalSheet', props);
  await becomesReady(t, screen, APPROVE, () => calls.length);
  assert.equal(screen.focused(), DECLINE);
  assert.equal(screen.announced(), DECLINE);

  // A following request replaces the sheet and must be read for itself.
  await screen.update({...props, item: {...item({content: 'Second request'}), id: 'request-2'}});
  assert.match(screen.text(), /Second request/);
  await becomesReady(t, screen, APPROVE, () => calls.length);
  await screen.press(APPROVE);
  assert.deepEqual(calls, [['approve', 'request-2', undefined]]);
});

for (const [control, expected] of [[APPROVE, ['approve', 'request-1', undefined]], [DECLINE, ['decline', 'request-1']], [PAUSE, ['pause', 'request-1']]] as const) {
  test(`${control} reports only its own decision for the visible request`, async t => {
    t.mock.timers.enable({apis: ['setTimeout']});
    const {calls, props} = sheet(item());
    const screen = await open(t, 'ApprovalSheet', props);
    await screen.show();
    await screen.act(() => t.mock.timers.tick(700));
    await screen.press(control);
    assert.deepEqual(calls, [expected]);
  });
}

test('declining needs no delay, and a busy signing sheet accepts no decision', async t => {
  const {calls, props} = sheet(item());
  const screen = await open(t, 'ApprovalSheet', props);
  assert.equal(screen.disabled(DECLINE), false);
  assert.equal(screen.disabled(PAUSE), false);

  await screen.update({...props, busy: true});
  assert.match(screen.text(), /Signing and publishing…/);
  for (const name of [APPROVE, DECLINE, PAUSE]) assert.equal(screen.disabled(name), true, name);
  await screen.back();
  assert.deepEqual(calls, []);

  await screen.update({...props, error: 'The signer did not answer.'});
  assert.match(screen.text(), /The signer did not answer\./);
  await screen.update({...props, item: null});
  assert.equal(screen.text(), '');
});

for (const [shape, window] of [['landscape', {width: 844, height: 390, scale: 3, fontScale: 1}],
  ['large text on a short screen', {width: 844, height: 390, scale: 3, fontScale: 2}]] as const) {
  test(`every signing decision stays available in ${shape}`, async t => {
    const {props} = sheet(null);
    const screen = await open(t, 'ApprovalSheet', props);
    device.window = window;
    await screen.update({...props, item: item()});
    assert.deepEqual(screen.names(), ['Show exact event', DECLINE, PAUSE, APPROVE]);
  });
}

test('long content is paged without hiding its end', async t => {
  const screen = await open(t, 'ApprovalSheet', sheet(item({content: 'a'.repeat(5000) + 'THE END'})).props);
  assert.match(screen.text(), /Page 1 of 2/);
  assert.ok(!screen.text().includes('THE END'));
  assert.equal(screen.disabled('Previous page'), true);
  await screen.press('Next page');
  assert.match(screen.text(), /Page 2 of 2[\s\S]*THE END/);
  assert.equal(screen.disabled('Next page'), true);
});

test('a like says so, names its post and shows no bare plus sign', async t => {
  const post = hex(0x61), author = hex(0x62);
  const screen = await open(t, 'ApprovalSheet', sheet(item({kind: 7, content: '+', tags: [['e', hex(0x60)], ['e', post], ['p', author]]})).props);
  assert.match(screen.text(), /^[\s\S]*Like a post\nRequested by/);
  assert.ok(screen.text().includes(`Post\n${post}\nAuthor\n${author}`));
  assert.doesNotMatch(screen.text(), /\n\+\n|Content|Reaction/);
});

test('an unknown event kind is named as unrecognised and dated in local time', async t => {
  const screen = await open(t, 'ApprovalSheet', sheet(item({kind: 7777, content: 'x'})).props);
  assert.match(screen.text(), /Unrecognised action \(kind 7777\)/);
  const local = new Date(1_700_000_000_000).toLocaleString(undefined, {year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit'});
  assert.ok(screen.text().includes('Dated ' + local));
});

test('an encrypted message review shows the recipient and readable text, not the ciphertext', async t => {
  const recipient = hex(0x55), event = snapshot({kind: 4, content: 'ciphertext', tags: [['p', recipient]]});
  const screen = await open(t, 'ApprovalSheet', sheet({...item(), event,
    direct: {recipient, encryption: 'nip44', plaintext: 'See you there', event}}).props);
  assert.ok(screen.text().includes('Encrypted for\n' + recipient));
  assert.match(screen.text(), /NIP-44 message\nSee you there/);
  assert.doesNotMatch(screen.text(), /ciphertext/);
});

test('a profile review lists the public fields and says missing fields are removed', async t => {
  const screen = await open(t, 'ApprovalSheet', sheet(item({kind: 0, content: JSON.stringify({name: 'Ada', about: 'Engines'})})).props);
  assert.match(screen.text(), /Update your public profile/);
  assert.match(screen.text(), /Fields left out of the new profile are removed\./);
  assert.match(screen.text(), /Ada/);
  assert.match(screen.text(), /Engines/);
});

test('an Outbox review lists each destination with the reason it was chosen', async t => {
  const author = hex(0x66), event = snapshot();
  const screen = await open(t, 'ApprovalSheet', sheet({...item(), event, outbox: {requestId: 'wire', event, ancillary: null, ownSource: 'nip65',
    requiredInboxes: ['wss://two.example.org/'], destinations: [{relay: 'wss://one.example.org/', sources: [{kind: 'own', author: user}]},
      {relay: 'wss://two.example.org/', sources: [{kind: 'inbox', author}, {kind: 'explicit'}]}]}}).props);
  assert.ok(screen.text().includes('wss://one.example.org/\nYour write relays'));
  assert.ok(screen.text().includes(`wss://two.example.org/\nRequired inbox for ${author} · Explicit destination`));
});

test('a new follow list needs its own confirmation, which never carries to another request', async t => {
  t.mock.timers.enable({apis: ['setTimeout']});
  const followed = hex(0x77), event = snapshot({kind: 3, content: '', tags: [['p', followed]]});
  const common = {request: {type: 'common.follow', id: 'wire', pubkeys: [followed]}, basis: null, target: null} as unknown as NonNullable<ApprovalItem['common']>;
  const request = {...item(), event, common};
  const {calls, props} = sheet(request);
  const screen = await open(t, 'ApprovalSheet', props);
  const wait = async () => { await screen.show(); await screen.act(() => t.mock.timers.tick(700)); };
  const confirm = (mark: string) => mark + ' Create a list using only the accounts shown here';
  assert.ok(screen.text().includes('Targets\n' + followed));

  await wait();
  assert.equal(screen.disabled(APPROVE), true);
  await screen.press(confirm('□'));
  assert.equal(screen.state(confirm('✓')).checked, true);
  assert.equal(screen.disabled(APPROVE), false);
  await screen.press(APPROVE);
  assert.deepEqual(calls, [['approve', 'request-1', 'request-1']]);

  await screen.update({...props, item: {...request, id: 'request-2'}});
  await wait();
  assert.equal(screen.state(confirm('□')).checked, false);
  assert.equal(screen.disabled(APPROVE), true);
});

/** Native approval leases for two requests from one open napplet. */
class Leases implements NativeApprovalLeasePort {
  private readonly requests = new Map<string, NativeApprovalLease>();
  private readonly live = new Set<NativeApprovalLease>();
  private readonly approved = new Set<NativeApprovalLease>();
  private readonly owner: ApprovalOrigin;
  constructor(owner: ApprovalOrigin) { this.owner = owner; }
  take(token: string) {
    const lease = {}; this.requests.set(token, lease); this.live.add(lease);
    return {lease, origin: this.owner, requestId: 'wire-' + token, event: {kind: 1, content: token, tags: [], created_at: 1_700_000_000}};
  }
  signingSource() { return {kind: 'approval' as const, token: 'token'}; }
  isLive(lease: NativeApprovalLease) { return this.live.has(lease); }
  mayReview(lease: NativeApprovalLease) { return this.live.has(lease) && !this.approved.has(lease); }
  approveOnce(lease: NativeApprovalLease) { return this.mayReview(lease) && !!this.approved.add(lease); }
  isApproved(lease: NativeApprovalLease) { return this.live.has(lease) && this.approved.has(lease); }
  cancel(lease: NativeApprovalLease) { this.live.delete(lease); }
  dismiss(lease: NativeApprovalLease) { this.live.delete(lease); }
  finish(lease: NativeApprovalLease) { this.live.delete(lease); }
  resume() {}
}

type NativeAnswer = 'approve' | 'REVIEW_DECLINED' | 'REVIEW_PAUSED';
type Native = {answer: NativeAnswer; reviews: EffectAuthority['review'][]};
async function workspace(t: Parameters<typeof becomesReady>[0], native?: Native, reviewsNatively = async () => true) {
  const secret = new Uint8Array(32).fill(3), owner = {...origin, user: getPublicKey(secret)};
  const signed: string[] = [], published: string[] = [];
  const service = new ApprovalService(new Leases(owner), {assertActive() {}}, {
    ...(native ? {reviewsNatively} : {}),
    async sign({event}, authority) {
      if (native) {
        native.reviews.push(authority.review);
        if (native.answer !== 'approve') throw new VaultError(native.answer);
      }
      signed.push(event.content);
      return JSON.parse(JSON.stringify(finalizeEvent({...event, tags: event.tags.map(tag => [...tag])}, secret)));
    },
    async publishEvent(event, destinations) {
      published.push(event.content);
      return destinations.map(relay => ({relay, eventId: event.id, status: 'accepted' as const, reason: ''}));
    },
  });
  t.mock.timers.enable({apis: ['setTimeout', 'setInterval']});
  service.focus(owner.sessionId);
  for (const token of ['First note', 'Second note']) assert.equal(service.enqueue(token, ['wss://one.example.org']), true);
  const screen = await open(t, 'ApprovalWorkspace', {service, epoch: 1, identity: {keyLabel: 'Matt'}, workspace: {sessions: [{id: owner.sessionId, title: 'Field notes'}]}});
  const wait = async () => { await screen.show(); await screen.act(() => t.mock.timers.tick(700)); };
  return {screen, service, signed, published, wait};
}

test('approving signs and publishes exactly the reviewed note, then reviews the next one', async t => {
  const {screen, signed, published, wait} = await workspace(t);
  assert.match(screen.text(), /Requested by Field notes[\s\S]*First note/);
  await wait();
  await screen.press(APPROVE);
  await screen.act(() => new Promise(resolve => setImmediate(resolve)));
  assert.deepEqual([signed, published], [['First note'], ['First note']]);
  assert.match(screen.text(), /Second note/);
  assert.equal(screen.disabled(APPROVE), true);
});

test('declining signs nothing and moves to the next request', async t => {
  const {screen, service, signed, wait} = await workspace(t);
  await wait();
  await screen.press(DECLINE);
  assert.match(screen.text(), /Second note/);
  assert.equal(service.getSnapshot().pending, 1);
  assert.deepEqual(signed, []);
});

test('the pause button declines one request and holds the rest until the user returns to them', async t => {
  const {screen, service, signed} = await workspace(t);
  await screen.press(PAUSE);
  assert.deepEqual(screen.names(), ['1 request waiting. Review']);
  assert.equal(service.getSnapshot().pending, 1);
  await screen.press('1 request waiting. Review');
  assert.match(screen.text(), /Second note/);
  assert.deepEqual(signed, []);
});

test('the system back gesture declines only the visible request and shows the next one', async t => {
  const {screen, service, signed} = await workspace(t);
  await screen.back();
  assert.match(screen.text(), /Second note/);
  assert.equal(service.getSnapshot().pending, 1);
  assert.equal(service.getSnapshot().reviewPaused, false);
  await screen.back();
  assert.equal(screen.text(), '');
  assert.deepEqual(signed, []);
});

test('leaving the app hides unanswered signing requests until the user returns to them', async t => {
  const {screen, signed} = await workspace(t);
  await screen.act(() => device.setAppState('background'));
  assert.doesNotMatch(screen.text(), /First note/);
  await screen.act(() => device.setAppState('active'));
  assert.deepEqual(screen.names(), ['2 requests waiting. Review']);
  await screen.press('2 requests waiting. Review');
  assert.match(screen.text(), /First note/);
  assert.equal(screen.disabled(APPROVE), true);
  assert.deepEqual(signed, []);
});

test('leaving the app with nothing waiting does not hide the next request', async t => {
  const {screen, service} = await workspace(t);
  await screen.back();
  await screen.back();
  await screen.act(() => device.setAppState('background'));
  await screen.act(() => device.setAppState('active'));
  assert.deepEqual(screen.names(), []);
  await screen.act(() => service.enqueue('Third note', ['wss://one.example.org']));
  assert.match(screen.text(), /Requested by Field notes[\s\S]*Third note/);
});

const settle = (screen: Awaited<ReturnType<typeof open>>) => screen.act(() => new Promise(resolve => setImmediate(resolve)));

test('a local key opens its native review straight away, with no sheet first', async t => {
  const native: Native = {answer: 'approve', reviews: []};
  const {screen, signed, published} = await workspace(t, native);
  for (let turn = 0; turn < 4; turn++) await settle(screen);
  assert.deepEqual([signed, published], [['First note', 'Second note'], ['First note', 'Second note']]);
  assert.deepEqual(native.reviews[0], {napplet: 'Field notes', account: 'Matt', action: 'Publish a note', notes: [], details: [], confirmation: null});
  assert.deepEqual(screen.names(), ['Published to 1 relay. Dismiss status']);
});

test('declining the native review shows no message and opens the next one', async t => {
  const native: Native = {answer: 'REVIEW_DECLINED', reviews: []};
  const {screen, service, signed} = await workspace(t, native);
  for (let turn = 0; turn < 4; turn++) await settle(screen);
  assert.equal(native.reviews.length, 2);
  assert.deepEqual([signed, screen.names(), service.getSnapshot().pending], [[], [], 0]);
});

test('declining and pausing in the native review holds the rest until the user returns to them', async t => {
  const native: Native = {answer: 'REVIEW_PAUSED', reviews: []};
  const {screen, service, signed} = await workspace(t, native);
  for (let turn = 0; turn < 4; turn++) await settle(screen);
  assert.equal(native.reviews.length, 1);
  assert.deepEqual(screen.names(), ['1 request waiting. Review']);
  assert.equal(service.getSnapshot().pending, 1);
  native.answer = 'approve';
  await screen.press('1 request waiting. Review');
  for (let turn = 0; turn < 2; turn++) await settle(screen);
  assert.deepEqual(signed, ['Second note']);
});

test('a request that arrives while the signing method is being read does not bring back the sheet', async t => {
  const native: Native = {answer: 'approve', reviews: []}, reads: (() => void)[] = [];
  // Like the vault, this refuses a second read while one is running.
  let reading = false;
  const {screen, service, signed} = await workspace(t, native, async () => {
    if (reading) throw new VaultError('AUTHORIZATION_DENIED');
    reading = true;
    await new Promise<void>(resolve => reads.push(resolve));
    reading = false;
    return true;
  });
  await screen.act(() => service.enqueue('Third note', ['wss://one.example.org']));
  await settle(screen);
  assert.deepEqual([screen.text(), reads.length], ['', 1]);
  for (let turn = 0; turn < 6; turn++) { reads.shift()?.(); await settle(screen); }
  assert.deepEqual(signed, ['First note', 'Second note', 'Third note']);
});

test('a busy vault is asked again, and only one that never answers gets the sheet', async t => {
  const native: Native = {answer: 'REVIEW_PAUSED', reviews: []};
  let refusals = 3;
  const {screen} = await workspace(t, native, async () => { if (refusals-- > 0) throw new VaultError('AUTHORIZATION_DENIED'); return true; });
  for (let turn = 0; turn < 5; turn++) {
    assert.deepEqual([screen.names(), native.reviews.length], [[], 0]);
    await screen.act(() => t.mock.timers.tick(100));
    await settle(screen);
    if (native.reviews.length) break;
  }
  assert.equal(native.reviews.length, 1);
  refusals = Infinity;
  await screen.press('1 request waiting. Review');
  for (let turn = 0; turn < 40; turn++) { await screen.act(() => t.mock.timers.tick(100)); await settle(screen); }
  assert.match(screen.text(), /Second note/);
  assert.equal(native.reviews.length, 1);
});

const accounts = (count: number, first = 1) => Array.from({length: count}, (_, index) => (first + index).toString(16).padStart(64, '0'));
const follows = (keys: readonly string[]) => snapshot({kind: 3, content: '', tags: keys.map(key => ['p', key])});
const replacing = (event: ApprovalItem['event'], before: readonly string[] | null, names: Record<string, string> = {}): ApprovalItem => {
  const current = before && finalizeEvent({kind: 3, content: '', created_at: 1, tags: before.map(key => ['p', key])}, new Uint8Array(32).fill(3));
  return {...item(), event, replacement: {list: 'follows', next: listEntries(event.event), status: 'compared', names,
    change: compareLists({event: current, partial: false}, event.event)}};
};

test('replacing a follow list shows the counts and who is removed, and needs its own confirmation', async t => {
  t.mock.timers.enable({apis: ['setTimeout']});
  const before = accounts(30), {calls, props} = sheet(replacing(follows(before.slice(0, 2)), before, {[before[2]!]: 'Ada'}));
  const screen = await open(t, 'ApprovalSheet', props);
  await screen.show(); await screen.act(() => t.mock.timers.tick(700));
  assert.match(screen.text(), /Your follow list has 30 accounts now\. After this it has 2\./);
  assert.ok(screen.text().includes(`Removed · 28\nAda · ${compactPublisher(before[2]!)}`));
  assert.ok(!/Content/.test(screen.text()));
  assert.ok(!screen.text().includes(formatNpub(before[29]!)));
  await screen.press('Show 8 more');
  assert.ok(screen.text().includes(formatNpub(before[29]!)));

  const confirm = (mark: string) => mark + ' Remove 28 of my 30 accounts';
  assert.equal(screen.disabled(APPROVE), true);
  await screen.press(confirm('□'));
  await screen.press(APPROVE);
  assert.deepEqual(calls, [['approve', 'request-1', 'request-1']]);

  // A fresh comparison needs a fresh confirmation.
  await screen.update({...props, item: replacing(follows(before.slice(0, 2)), before)});
  assert.equal(screen.state(confirm('□')).checked, false);
  assert.equal(screen.disabled(APPROVE), true);
});

test('an ordinary follow edit needs no extra confirmation', async t => {
  t.mock.timers.enable({apis: ['setTimeout']});
  const before = accounts(8), screen = await open(t, 'ApprovalSheet', sheet(replacing(follows([...before.slice(1), hex(0x77)]), before)).props);
  await screen.show(); await screen.act(() => t.mock.timers.tick(700));
  assert.match(screen.text(), /Removed · 1[\s\S]*Added · 1/);
  assert.equal(screen.disabled(APPROVE), false);
});

for (const [status, shown, confirmable] of [['checking', /Checking what this changes in your follow list…/, false],
  ['unavailable', /could not be read[\s\S]*New list · 1/, true]] as const) {
  test(`a follow list whose comparison is ${status} cannot be approved with one tap`, async t => {
    t.mock.timers.enable({apis: ['setTimeout']});
    const event = follows(accounts(1));
    const screen = await open(t, 'ApprovalSheet', sheet({...item(), event, replacement: {list: 'follows', next: listEntries(event.event), status}}).props);
    await screen.show(); await screen.act(() => t.mock.timers.tick(700));
    assert.match(screen.text(), shown);
    assert.equal(screen.disabled(APPROVE), true);
    const confirm = '□ Replace my follow list with only the accounts in this request';
    assert.equal(screen.names().includes(confirm), confirmable);
    if (confirmable) { await screen.press(confirm); assert.equal(screen.disabled(APPROVE), false); }
  });
}

test('the native review waits for a list comparison, then carries its warning and confirmation', async t => {
  const before = accounts(30), approvals: unknown[][] = [], declined: string[] = [];
  const compared = replacing(follows(before.slice(0, 2)), before, {[before[2]!]: 'Ada'});
  const checking: ApprovalItem = {...compared, replacement: {list: 'follows', next: compared.replacement!.next, status: 'checking'}};
  let current = checking;
  const props = {nappletTitle: 'Field notes', accountName: 'Matt', busy: false, blocked: false, mayApprove: () => true,
    service: {getSnapshot: () => ({current})}, approve: (...args: unknown[]) => approvals.push(args), onDecline: (id: string) => declined.push(id)};
  const screen = await open(t, 'NativeReview', {...props, item: checking});
  assert.match(screen.text(), /Checking what this changes in your follow list…/);
  await screen.press('Decline');
  assert.deepEqual([approvals, declined], [[], ['request-1']]);

  current = compared;
  await screen.update({...props, item: compared});
  await screen.update({...props, item: compared});
  assert.equal(approvals.length, 1);
  const {native} = approvals[0]![1] as {native: NonNullable<EffectAuthority['review']>};
  assert.match(native.notes.map(note => note.text).join('\n'), /has 30 accounts now\. After this it has 2\./);
  const removed = native.notes.find(note => note.label === 'Removed · 28')!;
  assert.ok(removed.text.startsWith('Ada · ') && /and 8 more, listed under Show details$/.test(removed.text));
  assert.ok(native.details.some(note => note.text.includes(formatNpub(before[29]!))));
  assert.equal(native.confirmation?.label, 'Remove 28 of my 30 accounts');
});

for (const [statuses, shown] of [[['accepted', 'accepted'], 'Published to 2 relays.'], [['accepted', 'rejected'], null], [['rejected', 'rejected'], null]] as const) {
  test(`an Outbox publication that was ${statuses.join(' then ')} shows ${shown ? 'a short status' : 'the full results'}`, async t => {
    const secret = new Uint8Array(32).fill(3), relays = ['wss://one.example.org/', 'wss://two.example.org/'];
    const event = captureEventSnapshot({kind: 1, content: 'Hello', tags: [], created_at: 1_700_000_000}, getPublicKey(secret), relays);
    const signed = JSON.parse(JSON.stringify(finalizeEvent({...event.event, tags: []}, secret)));
    const plan = {requestId: 'wire', event, ancillary: null, ownSource: 'skipped' as const, requiredInboxes: [],
      destinations: event.destinations.map(relay => ({relay, sources: [{kind: 'explicit' as const}]}))};
    const outcomes = event.destinations.map((relay, index) => ({relay, eventId: signed.id, status: statuses[index]!, reason: ''}));
    const receipt = captureOutboxPublicationReceipt(plan, signed, outcomes), request = {...item(), event, outbox: plan};
    const state = {focusedSessionId: origin.sessionId, reviewPaused: false, current: request as ApprovalItem | null, pending: 1, waiting: 1, pendingSessionIds: []};
    let snapshotNow = state;
    const listeners = new Set<() => void>();
    const service = {subscribe(listener: () => void) { listeners.add(listener); return () => listeners.delete(listener); }, getSnapshot: () => snapshotNow,
      revisionChanged() {}, foreground() {}, background() {}, refresh() {}, outboxReceipt: () => receipt, reviewsNatively: async () => false,
      async approve() { snapshotNow = {...state, current: null, pending: 0, waiting: 0}; for (const listener of listeners) listener(); return outcomes; }};
    t.mock.timers.enable({apis: ['setTimeout']});
    const screen = await open(t, 'ApprovalWorkspace', {service, epoch: 1, workspace: {sessions: [{id: origin.sessionId, title: 'Field notes'}]}});
    await screen.show(); await screen.act(() => t.mock.timers.tick(700));
    await screen.press(APPROVE);
    await screen.act(() => new Promise(resolve => setImmediate(resolve)));
    if (shown) assert.deepEqual(screen.names(), [shown + ' Dismiss status']);
    else assert.match(screen.text(), /Publication results[\s\S]*Rejected/);
  });
}
