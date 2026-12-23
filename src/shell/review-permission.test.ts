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
  const request = async (scope?: IdentityPermissionScope) => {
    const answers: string[] = [];
    await screen.act(() => {
      void service.authorize(registration, new AbortController().signal, () => {}, () => {}, scope)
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
  ['relay-direct', 'Allow encrypted message access?', 'encrypted messages', /read the content of kind 4 messages addressed to this identity/],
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
  const decisions: boolean[] = [];
  const snapshot = {grants: [], denied: [], busy: true, error: 'Identity access could not be saved.',
    review: {id: 1, origin: registration, owner: {...owner, scope: 'relay-direct'}, source: 'published'}};
  const service = {getSnapshot: () => snapshot, subscribe: () => () => {}, dismissPending() {},
    async decide(_id: number, allow: boolean) { decisions.push(allow); }};
  const screen = await open(t, 'IdentityListReview', {service});
  await screen.show();
  await screen.act(() => t.mock.timers.tick(700));
  for (const name of ['Saving permission…', 'Decline encrypted messages']) assert.equal(screen.disabled(name), true, name);
  await screen.back();
  assert.deepEqual(decisions, []);
  assert.match(screen.text(), /Identity access could not be saved\./);
});
