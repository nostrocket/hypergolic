import assert from 'node:assert/strict';
import test from 'node:test';
import {setImmediate} from 'node:timers/promises';
import {setup} from './harness.ts';

test('idle refreshes and unchanged badges preserve snapshot identity without scheduled work', async t => {
  const h = await setup(t);
  const changes = t.mock.fn();
  t.after(h.broker.subscribe(changes));
  const empty = h.broker.getSnapshot();
  h.broker.refresh();
  h.focus(h.peer.generation);
  h.focus(h.source.generation);
  assert.equal(h.broker.getSnapshot(), empty);
  assert.equal(changes.mock.callCount(), 0);

  await h.allow();
  t.mock.timers.enable({apis: ['setTimeout', 'setInterval']});
  const badge = {type: 'notify.badge', count: 2};
  await h.dispatch(h.source, badge).promise;
  const snapshot = h.broker.getSnapshot();
  changes.mock.resetCalls();
  await h.dispatch(h.source, badge).promise;
  h.broker.refresh();
  assert.equal(h.broker.getSnapshot(), snapshot);
  assert.equal(changes.mock.callCount(), 0);
  const state = t.mock.method(h.native, 'state');
  t.mock.timers.tick(600_000);
  assert.equal(state.mock.callCount(), 0);

  await h.dispatch(h.source, {...badge, count: 4}).promise;
  assert.equal(h.broker.getSnapshot().attributedBadges[0]?.count, 4);
  assert.equal(changes.mock.callCount(), 1);
});

test('only toast changes and card deadlines wake the broker, then all work stops', async t => {
  const h = await setup(t, () => Date.now());
  await h.allow();
  t.mock.timers.enable({apis: ['Date', 'setTimeout'], now: 1_000});
  const send = (title: string) => h.dispatch(h.source, {type: 'notify.send', id: title, title}).promise;
  await send('First');
  t.mock.timers.tick(1_000);
  await send('Second');
  const state = t.mock.method(h.native, 'state');
  const snapshot = h.broker.getSnapshot();
  t.mock.timers.tick(6_999);
  assert.equal(state.mock.callCount(), 0);
  assert.equal(h.broker.getSnapshot(), snapshot);
  t.mock.timers.tick(1);
  assert.equal(h.broker.getSnapshot().toast?.title, 'Second');
  t.mock.timers.tick(1_000);
  assert.equal(h.broker.getSnapshot().toast, null);
  state.mock.resetCalls();
  t.mock.timers.tick(290_999);
  assert.equal(state.mock.callCount(), 0);
  t.mock.timers.tick(1);
  assert.equal(h.broker.getSnapshot().cards.length, 1);
  t.mock.timers.tick(1_000);
  assert.equal(h.broker.getSnapshot().cards.length, 0);
  assert.deepEqual(h.sent.map(row => row.message), snapshot.cards.map(card => ({
    type: 'notify.dismissed', notificationId: card.id, reason: 'timeout',
  })));
  state.mock.resetCalls();
  t.mock.timers.tick(600_000);
  assert.equal(state.mock.callCount(), 0);
});

test('a hidden permission review checks its lease without publishing and stops on authority loss', async t => {
  const h = await setup(t);
  h.focus(h.peer.generation);
  t.mock.timers.enable({apis: ['setTimeout']});
  const empty = h.broker.getSnapshot();
  const pending = h.dispatch(h.source, {type: 'notify.permission.request', id: 'hidden'});
  await setImmediate();
  const state = t.mock.method(h.native, 'state');
  t.mock.timers.tick(250);
  assert.ok(state.mock.callCount() > 0);
  assert.equal(h.broker.getSnapshot(), empty);
  t.mock.method(h.native, 'mayDeliver', () => false);
  t.mock.timers.tick(250);
  await pending.promise;
  assert.equal(pending.reply(), undefined);
  assert.equal(h.broker.getSnapshot(), empty);
  state.mock.resetCalls();
  t.mock.timers.tick(60_000);
  assert.equal(state.mock.callCount(), 0);
});

test('background, revoke, dismissal, close and stop cancel scheduled card work', async t => {
  const h = await setup(t, () => Date.now());
  await h.allow();
  t.mock.timers.enable({apis: ['Date', 'setTimeout'], now: 1_000});
  const state = t.mock.method(h.native, 'state');
  for (const mode of ['background', 'dismiss', 'close', 'revoke', 'stop']) {
    const sent = h.dispatch(h.source, {type: 'notify.send', id: mode, title: mode, priority: 'low'});
    await sent.promise;
    assert.ok(sent.reply().notificationId);
    assert.equal(h.broker.getSnapshot().toast, null);
    if (mode === 'background') {
      h.lifecycle({available: false, foreground: false});
      h.lifecycle({available: true, foreground: true});
    }
    if (mode === 'dismiss') h.broker.dismiss(sent.reply().notificationId);
    if (mode === 'close') h.broker.close(h.source.generation);
    if (mode === 'revoke') await h.broker.revoke({...h.source, assertActive() {}}, '');
    if (mode === 'stop') h.broker.stop();
    assert.equal(h.broker.getSnapshot().cards.length, 0);
    state.mock.resetCalls();
    t.mock.timers.tick(600_000);
    assert.equal(state.mock.callCount(), 0, mode);
    if (mode === 'revoke') {
      const request = h.dispatch(h.source, {type: 'notify.permission.request', id: 'new-permission'});
      await setImmediate();
      h.broker.decide(h.broker.getSnapshot().review!.id, true);
      await request.promise;
    }
  }
});
