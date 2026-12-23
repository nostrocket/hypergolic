import test from 'node:test';
import assert from 'node:assert/strict';
import {openIdentityListAccess, type IdentityListOwner, type IdentityPermissionScope} from '../identity/identity-permissions.ts';
import type {NativeRegistration} from '../runtime/capability-protocol.ts';
import {formatNpub} from '../security/public-identity.ts';
import {DiskSQLite} from '../../tests/storage/harness.ts';
import {becomesReady, device, hex, open} from '../../tests/review-screens/harness.mts';

const registration: NativeRegistration = {user: hex(1), publisher: hex(2), appId: 'field-notes', version: hex(3), instanceId: 'one', sessionId: 'one',
  generation: 'one', epoch: 0, fixture: 'published', domains: ['identity', 'relay']};
const owner = {user: registration.user, publisher: registration.publisher, appId: registration.appId};
type Clock = Parameters<typeof becomesReady>[0];

/** The real permission service on a real database, with the policy it hands to the native host. */
async function setup(t: Clock) {
  t.mock.timers.enable({apis: ['setTimeout']});
  const sqlite = new DiskSQLite();
  let policy: readonly IdentityListOwner[] = [];
  const service = await openIdentityListAccess(sqlite, 'android', {replace(owners) { policy = [...owners]; }}, () => registration.user);
  const screen = await open(t, 'IdentityListReview', {service});
  // Hooks run in order, so the screen has already closed.
  t.after(async () => { await service.close(); sqlite.cleanup(); });
  const request = async (scope?: IdentityPermissionScope, change: Partial<NativeRegistration> = {}) => {
    const answers: string[] = [];
    await screen.act(() => {
      void service.authorize({...registration, ...change}, new AbortController().signal, () => {}, () => {}, scope)
        .then(() => answers.push('allowed'), () => answers.push('refused'));
    });
    return answers;
  };
  /** SQLite answers on later turns of the event loop. */
  const settled = async (answers: readonly string[]) => {
    for (let turn = 0; turn < 200 && (!answers.length || service.getSnapshot().busy); turn++)
      await screen.act(() => new Promise(resolve => setImmediate(resolve)));
  };
  return {service, screen, request, settled, policy: () => policy};
}

const scopes = [
  ['zaps', 'Allow zap receipt access?', 'zap receipts', /amounts, senders and messages from zap receipts/],
  ['blocks', 'Allow blocked account access?', 'blocked accounts', /which accounts you have blocked/],
  [undefined, 'Allow public list access?', 'public lists', /public mutes, bookmarks, pins and interests/],
] as const;
for (const [scope, title, label, detail] of scopes) {
  test(`${label}: the review names the request, waits, and Allow grants only that`, async t => {
    const {service, screen, request, settled, policy} = await setup(t);
    const answers = await request(scope);
    const text = screen.text();
    for (const shown of [title, 'Selected public identity\n' + formatNpub(registration.user), 'Requesting app\nfield-notes',
      'Publisher\n' + formatNpub(registration.publisher)]) assert.ok(text.includes(shown), shown);
    assert.match(text, detail);
    const allow = 'Allow ' + label;
    await becomesReady(t, screen, allow, () => answers.length + policy().length);
    assert.equal(screen.focused(), 'Decline ' + label);
    await screen.press(allow);
    await settled(answers);
    const granted = [{...owner, ...(scope && {scope})}];
    assert.deepEqual(answers, ['allowed']);
    assert.deepEqual(service.getSnapshot().grants, granted);
    assert.deepEqual(policy(), granted);
    assert.equal(screen.text(), '');

    // "Allow remembers this permission": the same napplet is not asked twice.
    const again = await request(scope);
    await settled(again);
    assert.deepEqual(again, ['allowed']);
    assert.equal(screen.text(), '');
  });

  for (const [way, leave] of [['Decline', 'press'], ['system back', 'back']] as const) {
    test(`${label}: ${way} grants nothing, and the next request asks again`, async t => {
      const {service, screen, request, policy} = await setup(t);
      const answers = await request(scope);
      await (leave === 'press' ? screen.press('Decline ' + label) : screen.back());
      assert.deepEqual(answers, ['refused']);
      assert.deepEqual([service.getSnapshot().grants, policy()], [[], []]);
      assert.equal(screen.text(), '');
      await request(scope);
      assert.ok(screen.text().includes(title));
      assert.equal(screen.disabled('Allow ' + label), true);
    });
  }
}

for (const [button, granted, asksInAnotherCard] of [
  ['Allow this time', {...owner, scope: 'relay-direct', version: registration.version, card: 'one'}, true],
  ['Always allow this version', {...owner, scope: 'relay-direct', version: registration.version}, false],
] as const) {
  test(`private messages: the review explains the access, waits, and "${button}" grants only that`, async t => {
    const {service, screen, request, settled, policy} = await setup(t);
    const answers = await request('relay-direct');
    for (const shown of ['Let this napplet read your private messages?',
      'It can read encrypted messages other people sent to this identity, including old ones. It can also send what it reads to other servers.',
      '“Allow this time” ends when you close this napplet, change identity or restart Hypergolic. “Always allow this version” does not cover updates, and you can revoke it in Settings.',
      'Selected public identity\n' + formatNpub(registration.user), 'Publisher\n' + formatNpub(registration.publisher)])
      assert.ok(screen.text().includes(shown), shown);
    assert.deepEqual(screen.names(), ['Allow this time', 'Always allow this version', 'Decline']);
    await becomesReady(t, screen, button, () => answers.length + policy().length);
    assert.equal(screen.focused(), 'Decline');
    await screen.press(button);
    await settled(answers);
    assert.deepEqual(answers, ['allowed']);
    assert.deepEqual(policy(), [granted]);
    assert.equal(screen.text(), '');

    const again = await request('relay-direct');
    await settled(again);
    assert.deepEqual(again, ['allowed']);
    await request('relay-direct', {sessionId: 'two', instanceId: 'two'});
    assert.equal(screen.text() !== '', asksInAnotherCard);
    if (asksInAnotherCard) await screen.press('Decline');
    await request('relay-direct', {version: hex(9)});
    assert.match(screen.text(), /Let this napplet read your private messages\?/);
    await screen.press('Decline');
    assert.deepEqual(service.getSnapshot().grants, asksInAnotherCard ? [] : [granted]);
  });
}

for (const [way, leave] of [['Decline', 'press'], ['system back', 'back']] as const) {
  test(`private messages: ${way} grants nothing, and the next request asks again`, async t => {
    const {screen, request, policy} = await setup(t);
    const answers = await request('relay-direct');
    await (leave === 'press' ? screen.press('Decline') : screen.back());
    assert.deepEqual(answers, ['refused']);
    assert.deepEqual(policy(), []);
    await request('relay-direct');
    for (const name of ['Allow this time', 'Always allow this version']) assert.equal(screen.disabled(name), true, name);
  });
}

test('Settings names the version a remembered message permission covers, and Revoke removes it', async t => {
  const {service, screen, request, settled, policy} = await setup(t);
  const answers = await request('relay-direct');
  await screen.show();
  await screen.act(() => t.mock.timers.tick(700));
  await screen.press('Always allow this version');
  await settled(answers);
  await screen.replace('IdentityListSettings', {service, user: registration.user});
  assert.match(screen.text(), /Private messages · Only version 03030303/);
  await screen.press('Revoke private messages for field-notes');
  await settled(answers);
  assert.deepEqual([service.getSnapshot().grants, policy()], [[], []]);
  assert.match(screen.text(), /No remembered permissions\./);
});

test('leaving the app or blocking the shell refuses a waiting permission request', async t => {
  const {service, screen, request, policy} = await setup(t);
  const left = await request('relay-direct');
  await screen.act(() => device.setAppState('background'));
  assert.deepEqual(left, ['refused']);
  assert.equal(screen.text(), '');
  await screen.act(() => device.setAppState('active'));
  const blocked = await request('relay-direct');
  await screen.update({service, blocked: true});
  assert.deepEqual(blocked, ['refused']);
  assert.deepEqual(policy(), []);
});

test('while a permission is being saved neither answer can be given', async t => {
  t.mock.timers.enable({apis: ['setTimeout']});
  const decisions: string[] = [];
  const snapshot = {grants: [], denied: [], busy: true, error: 'Identity access could not be saved.',
    review: {id: 1, origin: registration, owner: {...owner, scope: 'relay-direct', version: registration.version}, source: 'published'}};
  const service = {getSnapshot: () => snapshot, subscribe: () => () => {}, dismissPending() {},
    async decide(_id: number, decision: string) { decisions.push(decision); }};
  const screen = await open(t, 'IdentityListReview', {service});
  await screen.show();
  await screen.act(() => t.mock.timers.tick(700));
  for (const name of ['Saving permission…', 'Always allow this version', 'Decline']) assert.equal(screen.disabled(name), true, name);
  await screen.back();
  assert.deepEqual(decisions, []);
  assert.match(screen.text(), /Identity access could not be saved\./);
});
