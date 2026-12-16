import {createRendererHistory} from '../../src/runtime/renderer-history.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import {rendererRecovery} from '../../src/runtime/renderer-recovery.ts';

const ready = {type: 'ready', sessionId: 'card', generation: 'first'} as const;
const exit = {...ready, type: 'error', code: 'renderer-stopped', rendererExit: 'crashed'} as const;

test('only a native exit for the ready generation can automatically reopen a card', () => {
  for (const rendererExit of ['crashed', 'terminated'] as const) {
    const card = rendererRecovery('card');
    assert.equal(card.receive(0, ready), 'forward');
    assert.equal(card.receive(0, {...exit, sessionId: 'other'}), 'ignore');
    assert.equal(card.receive(0, {...exit, generation: 'old'}), 'ignore');
    assert.equal(card.receive(0, {...exit, rendererExit}), 'reopen');
    assert.equal(card.receive(0, ready), 'ignore');
    assert.equal(card.receive(0, exit), 'ignore');
    assert.equal(card.resume(0, false, true), undefined);
    assert.equal(card.resume(0, true, false), undefined);
    assert.equal(card.resume(0, true, true), 1);
    assert.equal(card.resume(0, true, true), undefined);
    assert.equal(card.receive(0, exit), 'ignore');
    assert.equal(card.receive(0, ready), 'ignore');
  }
});

test('startup failure, document errors, failed replies and integrity failures never trigger a restart', () => {
  assert.equal(rendererRecovery('card').receive(0, exit), 'manual');
  for (const failure of [{...exit, rendererExit: undefined}, {...exit, generation: undefined},
    {...exit, code: 'artifact-integrity'}, {...exit, code: 'response-delivery-failed'}]) {
    const card = rendererRecovery('card');
    card.receive(0, ready);
    assert.equal(card.receive(0, failure), 'forward');
    assert.equal(card.resume(0, true, true), undefined);
  }
});

test('a quick second exit requires a manual retry, even after a long wait off screen', () => {
  let time = 0;
  const card = rendererRecovery('card', () => time);
  card.receive(0, ready);
  assert.equal(card.receive(0, exit), 'reopen');
  time += 3600_000;
  assert.equal(card.resume(0, true, true), 1);
  card.receive(1, {...ready, generation: 'second'});
  time += 59_999;
  assert.equal(card.receive(1, {...exit, generation: 'second'}), 'manual');
  assert.equal(card.resume(1, true, true), 2);
  card.receive(2, {...ready, generation: 'third'});
  time += 60_000;
  assert.equal(card.receive(2, {...exit, generation: 'third'}), 'reopen');
});

test('two cards sharing a renderer recover independently only when selected', () => {
  const a = rendererRecovery('card'), b = rendererRecovery('b');
  a.receive(0, ready);
  b.receive(0, {...ready, sessionId: 'b'});
  assert.equal(a.receive(0, exit), 'reopen');
  assert.equal(b.receive(0, {...exit, sessionId: 'b'}), 'reopen');
  assert.equal(a.resume(0, true, true), 1);
  assert.equal(b.resume(0, false, true), undefined);
  assert.equal(b.resume(0, true, true), 1);
});

test('history shows native exits and successful reopens, but never stale callbacks or card data', () => {
  const history = createRendererHistory();
  const card = rendererRecovery('card', () => 0, history.record);
  card.receive(0, ready);
  card.receive(0, exit);
  card.receive(0, exit);
  card.resume(0, true, true);
  card.receive(0, ready);
  const before = history.snapshot();
  assert.deepEqual(before.map(e => e.event), ['crashed']);
  card.receive(1, ready);
  card.receive(1, ready);
  card.receive(1, {...exit, rendererExit: 'terminated'});
  card.resume(1, true, true);
  card.receive(2, ready);
  assert.deepEqual(history.snapshot().map(e => e.event), ['retried', 'manual', 'terminated', 'recovered', 'crashed']);
  for (let i = 0; i < 20; i++) history.record('terminated');
  assert.equal(before.length, 1);
  assert.equal(history.snapshot().length, 12);
  assert.equal(new Set(history.snapshot().map(e => e.id)).size, 12);
  assert.ok(history.snapshot().every(e => Object.keys(e).sort().join() === 'at,event,id'));
});
