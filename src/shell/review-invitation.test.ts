import test from 'node:test';
import assert from 'node:assert/strict';
import {hex, open} from '../../tests/review-screens/harness.mts';

type Context = Parameters<typeof open>[0];
type Decision = (owner: unknown, peerKey: string, token: string) => Promise<void>;
const ticket = {token: hex(7), peerKey: hex(8), name: 'Studio', peerName: 'Alex’s phone'};

/** The decisions that reach the saved directory, and whether the sheet asked to close. */
async function waiting(t: Context, saves = true) {
  const decisions: string[] = [];
  let closed = 0;
  const decide = (kind: string): Decision => async (_owner, peerKey, token) => { decisions.push([kind, peerKey, token].join(' ')); };
  const catalog = {acceptInvite: decide('join'), declineInvite: decide('decline')};
  const props = {
    ticket, directory: {invitations: [ticket], peers: [], rooms: []}, busy: false, problem: null, fix() {}, close() { closed++; },
    act: async (write: (target: typeof catalog, owner: unknown) => Promise<void>) => { await write(catalog, {}); return saves; },
  };
  const screen = await open(t, 'WaitingInviteSheet', props);
  return {screen, props, decisions, closed: () => closed};
}

for (const [way, leave] of [
  ['Android Back', (screen: Awaited<ReturnType<typeof open>>) => screen.back()],
  ['a tap outside', (screen: Awaited<ReturnType<typeof open>>) => screen.press('Close invitation')],
] as const) test(`${way} closes a waiting invitation without answering it`, async t => {
  const {screen, decisions, closed} = await waiting(t);
  assert.match(screen.text(), /Join Studio\?/);
  await leave(screen);
  assert.equal(closed(), 1);
  assert.deepEqual(decisions, []);
});

test('Decline refuses the exact invitation, then closes', async t => {
  const {screen, decisions, closed} = await waiting(t);
  await screen.press('Decline');
  assert.deepEqual(decisions, [`decline ${ticket.peerKey} ${ticket.token}`]);
  assert.equal(closed(), 1);
});

test('a refusal that was not saved keeps the invitation open', async t => {
  const {screen, closed} = await waiting(t, false);
  await screen.press('Decline');
  assert.equal(closed(), 0);
});

test('Join accepts the exact invitation, and Done only closes', async t => {
  const {screen, decisions, closed} = await waiting(t);
  await screen.press('Join Studio');
  assert.deepEqual(decisions, [`join ${ticket.peerKey} ${ticket.token}`]);
  await screen.press('Done');
  assert.equal(closed(), 1);
  assert.equal(decisions.length, 1);
});

test('the invitation stays open while an answer is being saved', async t => {
  const {screen, props, decisions, closed} = await waiting(t);
  await screen.update({...props, busy: true});
  await screen.back();
  await screen.press('Close invitation');
  assert.equal(closed(), 0);
  assert.deepEqual(decisions, []);
});
