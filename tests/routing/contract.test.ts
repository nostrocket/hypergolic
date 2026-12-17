import { test } from 'node:test';
import assert from 'node:assert/strict';
import { captureRoutingPayload, INC_LIMIT_CONTROL, parseIncChannelLimit, parseRoutingMessage, parseIntentRequest, routingPayload, ROUTING_LIMITS, transposeConvention } from '../../src/routing/routing-contract.ts';

test('capture exact immutable payload and matching routing role/convention', () => {
  const payload = { target: ['hello', 3, false, null], nested: { caption: '⚡' } };
  const request = parseIntentRequest({ archetype: 'note', action:'open', convention: 'napplet:note/open', payload, behavior: { focus: true } });
  payload.target[0] = 'changed'; assert.deepEqual(request.payload, { target: ['hello', 3, false, null], nested: { caption: '⚡' } });
  assert(Object.isFrozen(request) && Object.isFrozen(request.payload)); assert.equal(request.action, 'open');
  for (const fields of [
    {archetype:'note'}, {archetype:'note', action:'open'}, {archetype:'note', convention:'napplet:note/open'},
    ...['napplet:other/open', 'napplet:note/edit', 'napplet:note/open?q=1', 'napplet:note/open#target']
      .map(convention => ({archetype:'note', action:'open', convention})),
  ]) assert.throws(() => parseIntentRequest(fields));
  assert.deepEqual(parseIntentRequest({ archetype: 'note', action:'open', convention:'napplet:note/open', payload: null }).payload, null);
});
test('reject accessor/prototype/symbol/hidden/unsupported values without executing guest code', () => {
  let read = false; const accessor = { get archetype() { read = true; return 'note'; } };
  for (const value of [accessor, Object.create({ archetype: 'note' }), { archetype: 'note', sender: 'victim' }, { archetype: 'note', [Symbol('scope')]: true }]) assert.throws(() => parseIntentRequest(value));
  assert.equal(read, false);
  const cycle: { self?: unknown } = {}; cycle.self = cycle;
  for (const value of [cycle, undefined, -0, NaN, Infinity, BigInt(1), new Date(), new Uint8Array(2), [undefined], new Array(2), { hidden: undefined }]) assert.throws(() => routingPayload(value));
  const hidden = {}; Object.defineProperty(hidden, 'secret', { value: 1 }); assert.throws(() => routingPayload(hidden));
});
test('INC accepts complete Unicode pairs and rejects unpaired surrogates in values and keys', () => {
  const capture = (value: unknown) => captureRoutingPayload(value, ROUTING_LIMITS);
  const payload = {nested:['😀', {'𐐷':'é ⚡ 😀'}]};
  assert.deepEqual(capture(payload), payload);
  for (const unpaired of ['\ud83d', '\ude00', '\ud83d-a-\ude00']) {
    for (const invalid of [unpaired, {nested:[unpaired]}, {nested:[{[unpaired]:'finite'}]}]) {
      assert.throws(() => capture(invalid), TypeError);
      assert.throws(() => parseRoutingMessage({type:'inc.emit', topic:'unicode', payload:invalid}));
    }
  }
});
test('query transposition preserves text/plus and rejects ambiguity before delivery', () => {
  assert.deepEqual(transposeConvention('napplet:profile/open?pubkey=a%2Bb&truth=false&empty=', false), { convention: 'napplet:profile/open', payload: { pubkey: 'a+b', truth: 'false', empty: '' } });
  assert.deepEqual(transposeConvention('napplet:profile/open?x=a+b', false).payload, { x: 'a+b' });
  for (const uri of ['napplet:note/open#x','napplet:note/open?a=1&a=2','napplet:note/open?a=1&%61=2','napplet:note/open?a=%zz','napplet:note/open?','napplet:note/open?a']) assert.throws(() => transposeConvention(uri, false));
  assert.throws(() => transposeConvention('napplet:note/open?a=1', true));
});
test('canonical INC schema has no forged sender or invented emission receipt', () => {
  const emit = parseRoutingMessage({ type: 'inc.emit', topic: 'napplet:note/open?a=1' }); assert.deepEqual(emit, { type: 'inc.emit', topic: 'napplet:note/open', payload: { a: '1' } });
  for (const extra of [{ id: 'ack' }, { sender: 'victim' }, { peer: 'victim' }, { generation: 'old' }]) assert.throws(() => parseRoutingMessage({ type: 'inc.emit', topic: 'opaque', ...extra }));
  assert.deepEqual(parseRoutingMessage({ type: 'inc.subscribe', id: 'a1', topic: 'opaque?literal=yes' }), { type: 'inc.subscribe', id: 'a1', topic: 'opaque?literal=yes' });
  assert.deepEqual(parseRoutingMessage({ type: 'inc.channel.emit', channelId: 'c1', payload: null }), { type: 'inc.channel.emit', channelId: 'c1', payload: null });
});
test('INC accepts limit controls only on the designated internal carrier', () => {
  const close = {type:'inc.channel.close', channelId:'c1'};
  assert.deepEqual(parseRoutingMessage(close), close);
  const limit = {type:INC_LIMIT_CONTROL, limit:'buffer', channelId:'c1'};
  assert.deepEqual(parseIncChannelLimit(limit, INC_LIMIT_CONTROL), {type:'inc.__limit', limit:'buffer', channelId:'c1'});
  for (const message of [limit, {type:'inc.__limit', limit:'size'}, {type:close.type}, {...close, reason:'buffer overflow'}, {...close, limit:'size'}]) {
    assert.throws(() => parseRoutingMessage(message));
  }
  for (const message of [{...limit, sender:'forged'}, {...limit, limit:'unknown'}, {...limit, channelId:''}, {type:limit.type, limit:'buffer'}, close]) {
    assert.throws(() => parseIncChannelLimit(message, INC_LIMIT_CONTROL));
  }
  assert.throws(() => parseIncChannelLimit(limit, 'inc.__limit'));
});

test('engineering limits bound nested/large payloads and identifiers', () => {
  let nested: unknown = null; for (let i = 0; i < 34; i++) nested = { nested }; assert.throws(() => routingPayload(nested));
  assert.throws(() => routingPayload('⚡'.repeat(12000))); assert.throws(() => routingPayload(Array(2049).fill(null)));
  assert.throws(() => parseRoutingMessage({ type: 'intent.handlers', id: 'x'.repeat(129) }));
  assert.throws(() => parseIntentRequest({ archetype: 'note', behavior: { focus: 'yes' } }));
  assert.throws(() => parseRoutingMessage({ type: 'inc.event', sender: 'victim', topic: 'x' }));
});
