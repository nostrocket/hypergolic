import test from 'node:test';
import assert from 'node:assert/strict';
import {readPackagedPublication} from '../../src/napplets/packaged-publication.ts';
import {defaultTasks, packagedChoices, taskActions} from '../../src/routing/default-tasks.ts';
import {namedIntentId} from '../../src/routing/routing-contract.ts';
import {artifact, modernHandler} from './fixtures.ts';
import {setup, reviewReady, user, tick} from './harness.ts';

const owner = {user, assertActive() {}};
const note = {archetype:'note', action:'open', convention:'napplet:note/open'};
const profile = {archetype:'profile', action:'open', convention:'napplet:profile/open'};
const reader = (parameter: string, seed = 9) => modernHandler([['z','note'], ['i',note.convention,parameter]], ['intent'], seed);
const viewer = (seed: number) => modernHandler([['z','profile'], ['i',profile.convention,'pubkey']], ['intent'], seed);

test('verified packages remain suggestions until registration, with no preference on open or reinstall', async t => {
  const signal = new AbortController().signal;
  const fixture = await viewer(11);
  const {id, pubkey, kind, content, tags, created_at, sig} = fixture.manifest;
  const packagedEntries = [{eventId:id, signedEvent:{id, pubkey, kind, content, tags, created_at, sig}, readHtml:() => fixture.htmlBytes}];
  const choices = await packagedChoices(packagedEntries, signal);
  const choice = choices.find(value => value.roles.includes('profile'));
  assert.ok(choice);
  const [initial] = defaultTasks({handlers:[], defaults:[]}, [choice]);
  assert.equal(initial?.selected, undefined);
  assert.equal(initial?.packaged[0], choice);
  const invalid = {...packagedEntries[0]!, readHtml: () => new Uint8Array()};
  assert.deepEqual(await packagedChoices([invalid], signal), []);
  const h = await setup(t, await viewer(10), ['intent']);
  const target = (await h.catalog.list(owner)).handlers[0]!;
  await h.catalog.importDefault(owner, {archetype:'profile', current:null, target});
  const packaged = await readPackagedPublication(packagedEntries, choice.address, choice.eventId, () => {});
  assert.ok(packaged);
  await h.catalog.remember(owner, packaged);
  const [installed] = defaultTasks(await h.catalog.list(owner), [choice]);
  assert.equal(installed?.handlers.length, 2);
  assert.deepEqual(installed?.packaged, []);
  assert.equal(installed?.selected?.publisher, target.publisher);
  await h.catalog.prefer(owner, 'profile', null);
  await h.catalog.remember(owner, packaged);
  const [cleared] = defaultTasks(await h.catalog.list(owner), [choice]);
  assert.equal(cleared?.selected, undefined);
  assert.equal(cleared?.handlers.length, 2);
  assert.deepEqual(h.sent, []);
});

test('the actual reader must advertise target, even for explicit or recommended handlers', async t => {
  const h = await setup(t, await reader('target'), ['intent']);
  const other = await reader('event', 10);
  await h.catalog.remember(owner, other);
  const wrong = {publisher:other.manifest.pubkey, appId:h.target.appId};
  await h.catalog.prefer(owner, 'note', wrong);
  await h.register(h.target);
  const address = namedIntentId(wrong.publisher, wrong.appId);
  const request = {...note, handlerHint:{address}, payload:{target:{type:'event',id:'aa'.repeat(32)}}};
  const explicit = h.dispatch(h.source, {type:'intent.invoke', id:'explicit', request:{...request, handler:address}});
  await explicit.promise;
  assert.equal(explicit.reply().result.error, 'no handler');
  assert.equal(h.reviews.getSnapshot(), null);
  const pending = h.dispatch(h.source, {type:'intent.invoke', id:'reply', request});
  const {id, request:review} = await reviewReady(h.reviews);
  assert.ok(review.kind === 'intent');
  assert.equal(review.candidates.length, 1);
  assert.equal(review.selected?.publisher, h.target.publisher);
  assert.equal(review.recommendation, undefined);
  h.reviews.decide(id, {allow:true});
  await pending.promise;
  assert.equal(pending.reply().result.ok, true);
  assert.equal(h.sent.length, 1);
  assert.deepEqual(h.sent[0]!.message.delivery, {...note, payload:request.payload,
    sender:namedIntentId(h.source.publisher, h.source.appId)});
  const catalog = await h.catalog.list(owner);
  assert.equal(catalog.defaults[0]?.publisher, wrong.publisher);
  assert.deepEqual(taskActions(catalog.handlers.find(item => item.publisher === wrong.publisher)!, 'note'), []);
});

test('no compatible reader offers only local navigation and never forwards a payload or a recommendation', async t => {
  const opened: unknown[] = [];
  const h = await setup(t, await reader('event'), ['intent'], undefined, (...args) => opened.push(args));
  await h.catalog.remember(owner, await reader('text', 10));
  const origin = {...h.source, domains:[...h.source.domains].sort()};
  for (const allow of [false, true]) {
    const pending = h.dispatch(h.source, {type:'intent.invoke', id:'missing', request:{...note,
      payload:{secret:'kept at source'}, handlerHint:{address:namedIntentId(h.target.publisher,h.target.appId)}}});
    const review = await reviewReady(h.reviews);
    assert.deepEqual(review.request, {kind:'discover', origin, convention:note.convention});
    assert.deepEqual(opened, []);
    h.reviews.decide(review.id, {allow});
    await pending.promise;
    assert.equal(pending.reply().result.error, 'no handler');
    assert.deepEqual(opened, allow ? [[origin]] : []);
  }
  assert.deepEqual(h.activated, []);
  assert.deepEqual(h.sent, []);
  assert.deepEqual((await h.catalog.list(owner)).defaults, []);
});

test('two callers use a remembered viewer after a one-off change, each with fresh consent', async t => {
  const h = await setup(t, await viewer(9), ['intent']);
  await h.catalog.remember(owner, await viewer(10));
  await h.register(h.target);
  const catalog = await h.catalog.list(owner);
  const other = catalog.handlers.find(item => item.publisher !== h.target.publisher)!;
  await h.catalog.prefer(owner, 'profile', other);
  const second = {...h.source, sessionId:'second', instanceId:'second', generation:'other', appId:'other-caller'};
  h.additionalCallers.add(second.generation);
  const invoke = (id: string, source = h.source) => h.dispatch(source, {type:'intent.invoke', id, request:{...profile, payload:{pubkey:'22'.repeat(32)}}});
  for (const remember of [false, true]) {
    const pending = invoke('choose');
    const {id, request} = await reviewReady(h.reviews);
    assert.ok(request.kind === 'intent');
    assert.equal(request.selected?.publisher, other.publisher);
    const selected = request.candidates.find(item => item.publisher === h.target.publisher)!;
    h.reviews.decide(id, {allow:true, selected, remember});
    await pending.promise;
    assert.ok(pending.reply().result.ok);
    assert.equal((await h.catalog.list(owner)).defaults[0]?.publisher, remember ? h.target.publisher : other.publisher);
  }
  for (const source of [h.source, second]) {
    h.setFocus(source.generation);
    const pending = invoke('repeat', source);
    const {id, request} = await reviewReady(h.reviews);
    assert.ok(request.kind === 'intent');
    assert.equal(request.selected?.publisher, h.target.publisher);
    h.reviews.decide(id, {allow:false});
    await pending.promise;
    assert.equal(pending.reply().result.error, 'user cancelled');
  }
  assert.equal(h.sent.filter(item => item.message.type === 'intent.deliver').length, 2);
});

test('closing a ready generation during review never silently cold-starts its replacement', async t => {
  const h = await setup(t, await viewer(9), ['intent']);
  await h.register(h.target);
  const pending = h.dispatch(h.source, {type:'intent.invoke', id:'closed', request:profile});
  const {id} = await reviewReady(h.reviews);
  h.broker.close(h.target.generation);
  h.reviews.decide(id, {allow:true});
  await pending.promise;
  assert.equal(pending.reply().result.ok, false);
  assert.deepEqual(h.activated, []);
  assert.deepEqual(h.sent, []);
});

test('replacement during review invalidates both the old handoff and the old Settings choice', async t => {
  const h = await setup(t, await reader('target'), ['intent']);
  const pending = h.dispatch(h.source, {type:'intent.invoke', id:'changed', request:note});
  const {id, request} = await reviewReady(h.reviews);
  assert.ok(request.kind === 'intent' && request.selected);
  await h.catalog.remember(owner, await reader('event'));
  await assert.rejects(h.catalog.prefer(owner, 'note', request.selected));
  h.reviews.decide(id, {allow:true, remember:true});
  await pending.promise;
  assert.equal(pending.reply().result.ok, false);
  assert.deepEqual(h.activated, []);
  assert.deepEqual(h.sent, []);
  assert.deepEqual((await h.catalog.list(owner)).defaults, []);
});

test('removing registration after cold activation and before readiness prevents delivery', async t => {
  const h = await setup(t, await reader('target'), ['intent']);
  const pending = h.dispatch(h.source, {type:'intent.invoke', id:'cold', request:note});
  h.reviews.decide((await reviewReady(h.reviews)).id, {allow:true});
  for (let i=0; i<50 && !h.activated.length; i++) await tick();
  assert.equal(h.activated.length, 1);
  await h.catalog.remove(owner, h.target);
  await h.register(h.target);
  await pending.promise;
  assert.equal(pending.reply().result.ok, false);
  assert.deepEqual(h.sent, []);
});

test('a verified legacy caller can explicitly select its original text convention, never by default', async t => {
  const h = await setup(t, await reader('text'), ['intent']);
  const caller = await artifact(12, 'legacy', 'writer', 1_800_000_000, ['napplet:writer/compose']);
  await h.catalog.remember(owner, caller);
  const source = {...h.source, appId:'legacy', publisher:caller.manifest.pubkey, version:caller.manifest.versionId};
  const invoke = (handler: string) => h.dispatch(source, {type:'intent.invoke', id:'legacy', request:{
    ...note, handler, payload:{text:'original tracer'},
  }});
  const missing = invoke('default');
  await missing.promise;
  assert.equal(missing.reply().result.error, 'no handler');
  await h.register(h.target);
  const direct = invoke(namedIntentId(h.target.publisher, h.target.appId));
  const review = await reviewReady(h.reviews);
  h.reviews.decide(review.id, {allow:true});
  await direct.promise;
  assert.equal(direct.reply().result.ok, true);
  assert.equal(h.sent.length, 1);
});

test('unavailable saved viewer offers a separate review without replacing the default', async t => {
  const h = await setup(t, await viewer(9), ['intent']);
  const other = await viewer(10);
  await h.catalog.remember(owner, other);
  const preferred = {publisher:other.manifest.pubkey, appId:h.target.appId};
  await h.catalog.prefer(owner, 'profile', preferred);
  await h.register(h.target);
  h.rejectActivationWhen(publisher => publisher === preferred.publisher);
  const pending = h.dispatch(h.source, {type:'intent.invoke', id:'alternative', request:profile});
  const first = await reviewReady(h.reviews);
  assert.ok(first.request.kind === 'intent');
  assert.equal(first.request.selected?.publisher, preferred.publisher);
  h.reviews.decide(first.id, {allow:true});
  const second = await reviewReady(h.reviews);
  assert.ok(second.request.kind === 'intent');
  assert.equal(second.request.selected?.publisher, h.target.publisher);
  assert.deepEqual(h.sent, []);
  h.reviews.decide(second.id, {allow:true});
  await pending.promise;
  assert.equal(pending.reply().result.ok, true);
  assert.equal(h.sent.length, 1);
  assert.equal((await h.catalog.list(owner)).defaults[0]?.publisher, preferred.publisher);
});

test('either signed default receives only the exact selected public reply after cold launch', async t => {
  const readers = await Promise.all([reader('target', 21), reader('target', 22)]);
  const payload = {target:{type:'event',id:'ab'.repeat(32)}};
  for (const selected of readers) {
    const h = await setup(t, selected, ['intent']);
    const alternate = readers.find(other => other !== selected)!;
    await h.catalog.remember(owner, alternate);
    await h.catalog.prefer(owner, 'note', h.target);
    const pending = h.dispatch(h.source, {type:'intent.invoke', id:'reply', request:{...note,payload}});
    const review = await reviewReady(h.reviews);
    assert.ok(review.request.kind === 'intent');
    assert.equal(review.request.candidates.length,2);
    assert.equal(review.request.selected?.publisher,selected.manifest.pubkey);
    h.reviews.decide(review.id,{allow:true});
    for (let i=0; i<50 && !h.activated.length; i++) await tick();
    assert.deepEqual(h.activated,[selected.manifest.pubkey]);
    assert.equal(h.sent.length,0);
    await h.register(h.target);
    await pending.promise;
    assert.equal(pending.reply().result.ok,true);
    assert.equal(h.sent.length,1);
    assert.equal(h.sent[0]!.generation,h.target.generation);
    assert.deepEqual(h.sent[0]!.message.delivery,{...note,payload,
      sender:namedIntentId(h.source.publisher,h.source.appId)});
  }
});
