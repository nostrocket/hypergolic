import {loadTrace, sends} from '../reference-shell/trace.mts';
import test from 'node:test';
import assert from 'node:assert/strict';
import {setup, reviewReady} from './harness.ts';
async function channel(h: Awaited<ReturnType<typeof setup>>) {
  await h.register(h.source); await h.register(h.target);
  const before = h.sent.length;
  const call = h.dispatch(h.source, {type: 'inc.channel.open', id: 'open', target: h.peerId(h.target)});
  const review = await reviewReady(h.reviews); assert.equal(review.request.kind, 'channel');
  assert.equal(h.sent.length, before); h.reviews.decide(review.id, {allow: true}); await call.promise;
  assert.equal(call.reply().type, 'inc.channel.open.result'); assert.equal(call.reply().peer, h.peerId(h.target));
  assert.deepEqual(h.sent[before], {generation: h.target.generation, message: {type: 'inc.channel.opened', channelId: call.reply().channelId, peer: h.peerId(h.source)}});
  return call.reply().channelId as string;
}
test('topics are exact, approved, sender-attested, independent and never echo to the emitter', async t => {
 const h=await setup(t);await h.register(h.target);await h.subscribeTarget();
 const sent=h.dispatch(h.source,{type:'inc.emit',topic:'napplet:note/open',payload:{literal:'+',nested:[null,false,3]}});await sent.promise;assert.equal(sent.reply(),null);
 assert.deepEqual(h.sent,[{generation:h.target.generation,message:{type:'inc.event',topic:'napplet:note/open',sender:h.peerId(h.source),payload:{literal:'+',nested:[null,false,3]}}}]);
 await h.dispatch(h.target,{type:'inc.emit',topic:'napplet:note/open',payload:'no echo'}).promise;assert.equal(h.sent.length,1);
 await h.dispatch(h.source,{type:'inc.emit',topic:'napplet:note/open/extra',payload:'not exact'}).promise;assert.equal(h.sent.length,1);
 await h.dispatch(h.target,{type:'inc.unsubscribe',topic:'napplet:note/open'}).promise;
 await h.dispatch(h.source,{type:'inc.emit',topic:'napplet:note/open',payload:'unsubscribed'}).promise;assert.equal(h.sent.length,1);
});
test('INC routes opaque napplet topics by exact equality after approval', async t => {
  const host = await setup(t);
  await host.register(host.target);
  for (const topic of ['napplet:ping', 'napplet:ping?key=%2B']) {
    await host.subscribeTarget(topic);
    const send = (name: string) => host.dispatch(host.source, {type:'inc.emit', topic:name, payload:42}).promise;
    await send(topic + '/other');
    await send(topic);
    assert.deepEqual(host.sent.map(entry => entry.message), [{type:'inc.event', topic, sender:host.peerId(host.source), payload:42}]);
    await host.dispatch(host.target, {type:'inc.unsubscribe', topic}).promise;
    await send(topic);
    assert.equal(host.sent.length, 1);
    host.sent.length = 0;
  }
});
test('closing an INC topic during approval withdraws only its pending review', async t => {
  const host = await setup(t);
  await host.register(host.target);
  host.setFocus(host.target.generation);
  const topic = 'napplet:ping';
  const pending = host.dispatch(host.target, {type:'inc.subscribe', topic, id:'pending'});
  const review = await reviewReady(host.reviews);
  await host.dispatch(host.target, {type:'inc.unsubscribe', topic}).promise;
  assert.equal(host.reviews.getSnapshot(), null);
  host.reviews.decide(review.id, {allow:true});
  await pending.promise;
  assert.equal(pending.reply().error, 'user denied');
  await host.dispatch(host.source, {type:'inc.emit', topic, payload:'withdrawn'}).promise;
  assert.equal(host.sent.length, 0);
  await host.subscribeTarget(topic);
  await host.dispatch(host.source, {type:'inc.emit', topic, payload:'fresh'}).promise;
  assert.equal(host.sent[0]?.message.payload, 'fresh');
});
test('query transposition preserves text and plus before cross-view routing', async t => {
 const h=await setup(t);await h.register(h.target);await h.subscribeTarget();
 await h.dispatch(h.source,{type:'inc.emit',topic:'napplet:note/open?literal=a+b&flag=false&number=3'}).promise;
 assert.deepEqual(h.sent[0]?.message.payload,{literal:'a+b',flag:'false',number:'3'});
 await h.dispatch(h.source,{type:'inc.emit',topic:'napplet:note/open?literal=a&literal=b'}).promise;assert.equal(h.sent.length,1);
});
test('channel target notification precedes opener result; list and symmetric messages use the same opaque id', async t => {
 const h=await setup(t),id=await channel(h);
 for(const endpoint of [h.source,h.target]) {const list=h.dispatch(endpoint,{type:'inc.channel.list',id:'list'});await list.promise;assert.deepEqual(list.reply().channels,[{id,peer:endpoint===h.source?h.peerId(h.target):h.peerId(h.source)}]);}
 const send=h.dispatch(h.source,{type:'inc.channel.emit',channelId:id,payload:null});await send.promise;assert.equal(send.reply(),null);
 assert.deepEqual(h.sent[1],{generation:h.target.generation,message:{type:'inc.channel.event',channelId:id,sender:h.peerId(h.source),payload:null}});
 await h.dispatch(h.target,{type:'inc.channel.broadcast',payload:{reply:true}}).promise;assert.deepEqual(h.sent[2],{generation:h.source.generation,message:{type:'inc.channel.event',channelId:id,sender:h.peerId(h.target),payload:{reply:true}}});
 assert.equal(h.reviews.getSnapshot(),null);
});
test('oversized topic messages are not routed and oversized channel messages close both ends', async t => {
  const h = await setup(t), id = await channel(h);
  await h.subscribeTarget();
  const topic = 'napplet:note/open';
  const fits = '⚡'.repeat(10_922);
  const oversized = fits + 'é'.repeat(20);
  assert.equal(Buffer.byteLength(JSON.stringify(fits)), 32_768);
  assert.equal(Buffer.byteLength(JSON.stringify(oversized)), 32_808);
  h.sent.length = 0;
  await h.dispatch(h.source, {type:'inc.emit', topic, payload:oversized}).promise;
  assert.equal(h.sent.length, 0);
  await h.dispatch(h.source, {type:'inc.emit', topic, payload:fits}).promise;
  assert.deepEqual(h.sent, [{
    generation:h.target.generation,
    message:{type:'inc.event', topic, sender:h.peerId(h.source), payload:fits},
  }]);

  await h.dispatch(h.source, {type:'inc.channel.emit', channelId:id, payload:oversized}).promise;
  const closed = {type:'inc.channel.closed', channelId:id, reason:'payload too large'};
  assert.deepEqual(h.sent.slice(1), [
    {generation:h.source.generation, message:closed},
    {generation:h.target.generation, message:closed},
  ]);
  await h.dispatch(h.source, {type:'inc.channel.emit', channelId:id, payload:fits}).promise;
  assert.equal(h.sent.length, 3);
});

test('INC broadcast closes an overflowed recipient and delivers the exact payload on surviving channels', async t => {
  const h = await setup(t), failedId = await channel(h);
  const healthy = {...h.source, appId:'third', generation:'third-generation', sessionId:'third-view', instanceId:'third-view', domains:['inc']};
  await h.register(healthy);
  const opening = h.dispatch(h.source, {type:'inc.channel.open', id:'second', target:h.peerId(healthy)});
  const review = await reviewReady(h.reviews);
  h.reviews.decide(review.id, {allow:true});
  await opening.promise;
  const healthyId = opening.reply().channelId;
  assert.equal(typeof healthyId, 'string');
  const nativeSend = h.native.send.bind(h.native);
  h.native.send = (generation, revision, message) =>
    generation === h.target.generation && message.type === 'inc.channel.event' ? false : nativeSend(generation, revision, message);

  const payload = JSON.parse('{"label":"é / ⚡ +","nested":[null,false,0,{"__proto__":{"literal":true},"empty":""}]}');
  h.sent.length = 0;
  await h.dispatch(h.source, {type:'inc.channel.broadcast', payload}).promise;
  const closed = {type:'inc.channel.closed', channelId:failedId, reason:'buffer overflow'};
  assert.deepEqual(h.sent, [
    {generation:h.source.generation, message:closed},
    {generation:h.target.generation, message:closed},
    {generation:healthy.generation, message:{type:'inc.channel.event', channelId:healthyId, sender:h.peerId(h.source), payload}},
  ]);
  const list = h.dispatch(h.source, {type:'inc.channel.list', id:'surviving'});
  await list.promise;
  assert.deepEqual(list.reply().channels, [{id:healthyId, peer:h.peerId(healthy)}]);

  await h.dispatch(h.source, {type:'inc.channel.broadcast', payload:'x'.repeat(32_767)}).promise;
  assert.deepEqual(h.sent.slice(3), [h.source, healthy].map(endpoint => ({
    generation:endpoint.generation,
    message:{type:'inc.channel.closed', channelId:healthyId, reason:'payload too large'},
  })));
});

test('INC limit controls cannot close another endpoint’s channel or overload public close', async t => {
  const h = await setup(t), id = await channel(h);
  const foreign = {...h.source, appId:'foreign', generation:'foreign-generation', sessionId:'foreign-view', instanceId:'foreign-view', domains:['inc']};
  const revoked = {...foreign, generation:'revoked-generation'};
  await h.register(foreign);
  await h.register(revoked);
  h.revoke(revoked.generation);
  h.sent.length = 0;
  for (const [endpoint, message] of [
    [h.source, {type:'inc.channel.close'}],
    [h.source, {type:'inc.channel.close', channelId:id, reason:'buffer overflow'}],
    [h.source, {type:'inc.channel.close', limit:'size'}],
    [h.source, {type:'hypergolic.inc.limit', limit:'size'}],
    [h.source, {type:'inc.__limit', limit:'buffer'}],
    [h.source, {type:'inc.__limit', limit:'size', sender:'forged'}],
    [h.source, {type:'inc.__limit', limit:'unknown', channelId:id}],
    [foreign, {type:'inc.__limit', limit:'size', channelId:id}],
    [revoked, {type:'inc.__limit', limit:'size', channelId:id}],
  ] as const) {
    await h.dispatch(endpoint, message).promise;
  }
  assert.equal(h.sent.length, 0);
  await h.dispatch(h.target, {type:'inc.__limit', limit:'buffer', channelId:id}).promise;
  assert.deepEqual(h.sent, [h.source, h.target].map(endpoint => ({
    generation:endpoint.generation,
    message:{type:'inc.channel.closed', channelId:id, reason:'buffer overflow'},
  })));
});

test('unknown, ambiguous, inactive and rejected peers never create a channel', async t => {
 const h=await setup(t);await h.register(h.source);
 const missing=h.dispatch(h.source,{type:'inc.channel.open',id:'missing',target:'missing-peer'});await missing.promise;assert.equal(missing.reply().error,'peer unavailable');
 await h.register(h.target);h.targetReady(false);const notReady=h.dispatch(h.source,{type:'inc.channel.open',id:'not-ready',target:h.peerId(h.target)});await notReady.promise;assert.equal(notReady.reply().error,'peer unavailable');h.targetReady(true);
 const denied=h.dispatch(h.source,{type:'inc.channel.open',id:'denied',target:h.peerId(h.target)});const review=await reviewReady(h.reviews);h.reviews.decide(review.id,{allow:false});await denied.promise;assert.equal(denied.reply().error,'user denied');assert.equal(h.sent.length,0);
 await h.register({...h.target,generation:'other-handler-generation',sessionId:'other-handler-view',instanceId:'other-handler-view'});
 const ambiguous=h.dispatch(h.source,{type:'inc.channel.open',id:'ambiguous',target:h.target.appId});await ambiguous.promise;assert.equal(ambiguous.reply().error,'peer unavailable');assert.equal(h.sent.length,0);
});
test('peer removal while channel review is open prevents notification and success', async t => {
 const h=await setup(t);await h.register(h.source);await h.register(h.target);
 const call=h.dispatch(h.source,{type:'inc.channel.open',id:'open',target:h.peerId(h.target)});const review=await reviewReady(h.reviews);h.broker.close(h.target.generation);h.reviews.decide(review.id,{allow:true});await call.promise;
 assert.equal(call.reply().error,'routing unavailable');assert.equal(h.sent.length,0);
});
test('explicit and endpoint close are symmetric terminal transitions with no later payload', async t => {
 const h=await setup(t),id=await channel(h);await h.dispatch(h.target,{type:'inc.channel.close',channelId:id}).promise;
 assert.deepEqual(h.sent.slice(1).map(value=>value.message),[{type:'inc.channel.closed',channelId:id,reason:'closed'},{type:'inc.channel.closed',channelId:id,reason:'closed'}]);
 await h.dispatch(h.source,{type:'inc.channel.emit',channelId:id,payload:'late'}).promise;assert.equal(h.sent.length,3);
 const next=await channel(h);h.broker.close(h.target.generation);assert.deepEqual(h.sent.at(-1),{generation:h.source.generation,message:{type:'inc.channel.closed',channelId:next,reason:'peer destroyed'}});
});
test('background delivers no payload backlog, retains only terminal closure and requires a fresh open review', async t => {
 const h=await setup(t),id=await channel(h);h.lifecycle({available:false,foreground:false});
 await h.dispatch(h.source,{type:'inc.channel.emit',channelId:id,payload:'background secret'}).promise;assert.equal(h.sent.length,1);
 h.lifecycle({available:true,foreground:true});assert.deepEqual(h.sent.slice(1).map(value=>value.message.type),['inc.channel.closed','inc.channel.closed']);
 const list=h.dispatch(h.source,{type:'inc.channel.list',id:'list'});await list.promise;assert.deepEqual(list.reply().channels,[]);
 const next=h.dispatch(h.source,{type:'inc.channel.open',id:'new',target:h.peerId(h.target)});const review=await reviewReady(h.reviews);assert.equal(review.request.kind,'channel');h.reviews.decide(review.id,{allow:false});await next.promise;
 assert.equal(h.sent.some(value=>value.message.payload==='background secret'),false);
});
test('native push overflow closes a channel and retries only its bounded terminal control record', async t => {
 const h=await setup(t),id=await channel(h);h.denyPush(true);
 await h.dispatch(h.source,{type:'inc.channel.emit',channelId:id,payload:'cannot enqueue'}).promise;
 const list=h.dispatch(h.source,{type:'inc.channel.list',id:'list'});await list.promise;assert.deepEqual(list.reply().channels,[]);
 h.denyPush(false);await h.dispatch(h.source,{type:'inc.channel.list',id:'flush'}).promise;
 assert.deepEqual(h.sent.slice(1).map(value=>value.message),[{type:'inc.channel.closed',channelId:id,reason:'buffer overflow'},{type:'inc.channel.closed',channelId:id,reason:'buffer overflow'}]);
});

test('a third loaded endpoint cannot use an observed channel id to emit, close or join it', async t => {
 const h=await setup(t),id=await channel(h),third={...h.target,appId:'third',generation:'third-generation',sessionId:'third-view',instanceId:'third-view'};await h.register(third);
 for(const message of [{type:'inc.channel.emit',channelId:id,payload:'third-party secret'},{type:'inc.channel.close',channelId:id}]) await h.dispatch(third,message).promise;
 const list=h.dispatch(third,{type:'inc.channel.list',id:'third-list'});await list.promise;assert.deepEqual(list.reply().channels,[]);assert.equal(h.sent.length,1);
 const original=h.dispatch(h.source,{type:'inc.channel.list',id:'original-list'});await original.promise;assert.equal(original.reply().channels[0].id,id);
});
test('native carrier expiry while channel review is displayed revokes the exact approval and recipient', async t => {
 const h=await setup(t);await h.register(h.target);const call=h.dispatch(h.source,{type:'inc.channel.open',id:'expires',target:h.peerId(h.target)});const review=await reviewReady(h.reviews);h.expire(call.token);h.reviews.decide(review.id,{allow:true});await call.promise;
 assert.equal(call.reply(),undefined);assert.equal(h.reviews.getSnapshot(),null);assert.equal(h.sent.length,0);
});
test('topic and channel quotas bound a loaded session rather than silently widening permission', async t => {
 const h=await setup(t);await h.register(h.target);h.setFocus(h.target.generation);
 for(let index=0;index<16;index++) {const call=h.dispatch(h.target,{type:'inc.subscribe',id:'sub-'+index,topic:'topic-'+index});const review=await reviewReady(h.reviews);h.reviews.decide(review.id,{allow:true});await call.promise;assert.equal(call.reply().error,undefined);}
 const full=h.dispatch(h.target,{type:'inc.subscribe',id:'full',topic:'topic-16'});await full.promise;assert.equal(full.reply().error,'topic limit reached');assert.equal(h.reviews.getSnapshot(),null);
 h.setFocus(h.source.generation);for(let index=0;index<8;index++) await channel(h);
 const ninth=h.dispatch(h.source,{type:'inc.channel.open',id:'ninth',target:h.peerId(h.target)});const review=await reviewReady(h.reviews);h.reviews.decide(review.id,{allow:true});await ninth.promise;assert.equal(ninth.reply().error,'peer unavailable');assert.equal(h.sent.length,8);
});
test('identity/epoch transition cannot reuse old topic permission, channel ids or delayed terminal records', async t => {
 const h=await setup(t),id=await channel(h);await h.subscribeTarget();h.lifecycle({user:'05'.repeat(32),epoch:1,available:true,ownerAvailable:true});
 await h.dispatch(h.source,{type:'inc.emit',topic:'napplet:note/open',payload:'old identity'}).promise;await h.dispatch(h.target,{type:'inc.channel.emit',channelId:id,payload:'old channel'}).promise;assert.equal(h.sent.length,1);
 h.lifecycle({user:h.source.user,epoch:2,available:true,ownerAvailable:true});await h.dispatch(h.source,{type:'inc.channel.list',id:'old-list'}).promise;assert.equal(h.sent.length,1);
});

test('Topic sender IDs distinguish publishers and instances and expire on replacement', async t => {
  const h = await setup(t);
  await h.register(h.target);
  await h.subscribeTarget();
  const second = {...h.source, generation:'second-view', instanceId:'second'};
  const other = {...h.source, generation:'other-publisher', publisher:'09'.repeat(32)};
  const emit = async (registration: typeof h.source) => {
    await h.dispatch(registration, {type:'inc.emit', topic:'napplet:note/open'}).promise;
    const sender = h.sent.at(-1)?.message.sender;
    assert.equal(typeof sender, 'string');
    return sender;
  };
  const firstId = await emit(h.source);
  const secondId = await emit(second);
  const otherId = await emit(other);
  assert.equal(new Set([firstId, secondId, otherId]).size, 3);
  assert.equal(await emit(h.source), firstId);
  h.broker.close(h.source.generation);
  const replacementId = await emit({...h.source, generation:'replacement-view'});
  assert.notEqual(replacementId, firstId);
  const stale = h.dispatch(h.target, {type:'inc.channel.open', id:'stale', target:firstId});
  await stale.promise;
  assert.equal(stale.reply().error, 'peer unavailable');
  h.setFocus(h.target.generation);
  const open = h.dispatch(h.target, {type:'inc.channel.open', id:'selected', target:secondId});
  const review = await reviewReady(h.reviews);
  h.reviews.decide(review.id, {allow:true});
  await open.promise;
  assert.equal(open.reply().peer, secondId);
  assert.equal(h.sent.at(-1)?.generation, second.generation);
});

test('Lean intent returns no handler for the unregistered archetype', async t => {
  const step = loadTrace('intent').steps[10];
  const host = await setup(t);
  const call = host.dispatch(host.source, step.input.msg);
  await call.promise;
  const {result, ...envelope} = call.reply();
  const {archetype, action, convention, handled, ...required} = result;
  const request = step.input.msg.request;
  for (const [value, requested] of [[archetype, request.archetype], [action, request.action], [convention, request.convention], [handled, false]]) {
    if (value !== undefined) assert.equal(value, requested);
  }
  assert.deepEqual([{...envelope, result: required}], sends(step).map(row => row.msg));
  assert.deepEqual(host.activated, []);
});
