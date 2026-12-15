import {returnFromIntent} from '../../src/shell/intent-navigation.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRoutingTargets } from '../../src/routing/routing-targets.ts';
import { openNapplet, emptyWorkspace } from '../../src/shell/workspace.ts';
import type { NappletDescriptor } from '../../src/shell/workspace.ts';
import type { IdentityTransition } from '../../src/security/identity-transition.ts';
import type { RuntimeOwner } from '../../src/runtime/runtime-owner.ts';
import { setup } from './harness.ts';
import { modernHandler } from './fixtures.ts';

test('unfocused modern dispatch rejects a cold pin without preparing it and reuses a ready exact instance', async t => {
  const h = await setup(t, await modernHandler(), ['intent']);
  const {handlers: [handler]} = await h.catalog.list({user: h.source.user, assertActive() {}});
  const first: NappletDescriptor = {...handler!, id: 'cold', source: 'published'};
  const ready = {...first, id: 'ready'};
  let workspace = emptyWorkspace();
  const identity = { getSnapshot: () => ({
    phase: 'ready', session: {epoch: h.source.epoch, vault: {selectedPubkey: h.source.user}, workspace: {
      getSnapshot: () => ({workspace, error: null}),
      change: () => assert.fail('focus:false must not change the workspace'),
      flush: async () => {},
    }},
  }) } as unknown as Pick<IdentityTransition, 'getSnapshot'>;
  const runtime = {publishedReadyGeneration: (session: NappletDescriptor) => session.id === ready.id ? 'ready-generation' : null,
    prepareInstalled: async () => assert.fail('cold focus:false must not prepare a session'),
  } as unknown as RuntimeOwner;
  const targets = createRoutingTargets(identity, () => runtime, h.reviews, h.native);
  const activate = () => targets.activate(handler!, {archetype: 'napptest', action: 'open', convention:'napplet:napptest/open', behavior: {focus: false}},
    new AbortController().signal, () => {}, h.source, h.native.state().revision);
  assert.equal(await activate(), null);
  workspace = openNapplet(workspace, first);
  assert.equal(await activate(), null);
  workspace = openNapplet(workspace, {...ready, eventId: '1'.repeat(64)});
  assert.equal(await activate(), null);
  workspace = openNapplet(openNapplet(emptyWorkspace(), first), ready);
  assert.equal(await activate(), ready.id);
});

test('foreground activation binds the back destination to the reviewed native session', async t => {
  const h = await setup(t, await modernHandler(), ['intent']);
  const {handlers: [handler]} = await h.catalog.list({user: h.source.user, assertActive() {}});
  const target: NappletDescriptor = {...handler!, id: 'target', source: 'published'};
  const source: NappletDescriptor = {...target, appId:'sender', id:h.source.sessionId};
  let workspace = openNapplet(openNapplet(openNapplet(emptyWorkspace(), {...source, id:'other-sender'}), target), source);
  const controller = {admitView: () => true, getSnapshot: () => ({workspace, error:null}), change: (next: typeof workspace) => {workspace=next;}, flush:async () => {}};
  const identity = {getSnapshot: () => ({phase:'ready',session:{epoch:h.source.epoch,vault:{selectedPubkey:h.source.user},workspace:controller}})} as unknown as Pick<IdentityTransition, 'getSnapshot'>;
  const targets=createRoutingTargets(identity, () => null, h.reviews,h.native);
  const request={archetype:'napptest',action:'open',convention:'napplet:napptest/open'};
  await targets.activate(handler!,request,new AbortController().signal,()=>{},h.source,h.native.state().revision);
  assert.deepEqual(workspace.intentTrail,[source.id,target.id]);
  await assert.rejects(targets.activate(handler!,request,new AbortController().signal,()=>{},{...h.source,user:'ff'.repeat(32)},h.native.state().revision));
  assert.deepEqual(workspace.intentTrail,[source.id,target.id]);
});

test('Discover opens or reuses the ordinary catalog with a path back to the exact caller', async t => {
  const h = await setup(t);
  const source: NappletDescriptor = {publisher:h.source.publisher, appId:h.source.appId, version:h.source.version,
    id:h.source.sessionId, title:'caller', source:'published'};
  let workspace = openNapplet(emptyWorkspace(), source);
  const controller = {admitView: () => true, getSnapshot: () => ({workspace, error:null}), change: (next: typeof workspace) => {workspace=next;}};
  const identity = {getSnapshot: () => ({phase:'ready',session:{epoch:h.source.epoch,vault:{selectedPubkey:h.source.user},workspace:controller}})} as unknown as Pick<IdentityTransition, 'getSnapshot'>;
  const catalog = workspace.pins![0]!;
  let count = 0;
  const runtime = {descriptor(...args: unknown[]) {
    count++;
    assert.deepEqual(args, ['napplet-discovery',1]);
    return catalog;
  }} as unknown as RuntimeOwner;
  const targets = createRoutingTargets(identity, () => runtime, h.reviews, h.native);
  targets.discover!({...h.source, epoch:h.source.epoch + 1});
  assert.equal(count, 0);
  for (let i = 0; i < 2; i++) {
    targets.discover!(h.source);
    assert.deepEqual(workspace.intentTrail, [source.id, catalog.id]);
    assert.equal(workspace.sessions.length, 2);
    workspace = returnFromIntent(workspace);
    assert.equal(workspace.focusedId, source.id);
  }
  assert.equal(count, 1);
});

test('reviewed workspace destinations cannot be silently reopened after close or replacement', async t => {
  const h = await setup(t, await modernHandler(), ['intent']);
  const handler = (await h.catalog.list({user:h.source.user, assertActive() {}})).handlers[0]!;
  const target: NappletDescriptor = {...handler, id:'target', source:'published'};
  let workspace = openNapplet(emptyWorkspace(), target);
  const controller = {admitView: () => true, getSnapshot: () => ({workspace, error:null})};
  const identity = {getSnapshot: () => ({session:{workspace:controller}})} as unknown as Pick<IdentityTransition, 'getSnapshot'>;
  const targets = createRoutingTargets(identity, () => null, h.reviews, h.native);
  const guard = targets.capture!();
  guard(handler);
  workspace = emptyWorkspace();
  assert.throws(() => guard(handler), {code:'REVOKED'});
  workspace = openNapplet(emptyWorkspace(), {...target, eventId:'ee'.repeat(32)});
  assert.throws(() => guard(handler), {code:'REVOKED'});
});

test('a revoked cold launch cannot commit after the secondary permission review', async t => {
  const h = await setup(t, await modernHandler(), ['intent']);
  const handler = (await h.catalog.list({user:h.source.user, assertActive() {}})).handlers[0]!;
  const workspace = emptyWorkspace();
  const controller = {getSnapshot: () => ({workspace, error:null}), change: () => assert.fail('stale navigation')};
  const identity = {getSnapshot: () => ({phase:'ready',session:{epoch:h.source.epoch,vault:{selectedPubkey:h.source.user},workspace:controller}})} as unknown as Pick<IdentityTransition, 'getSnapshot'>;
  let admitted = false;
  const runtime = {prepareInstalled: async (_handler: unknown, _signal: AbortSignal, review: (request: unknown) => Promise<boolean>) => {
    admitted = await review({eventId:handler.eventId});
    assert.fail('recheck must stop admission');
  }} as unknown as RuntimeOwner;
  const targets = createRoutingTargets(identity, () => runtime, h.reviews, h.native);
  const request = {archetype:'napptest', action:'open', convention:'napplet:napptest/open'};
  const pending = targets.activate(handler, request, new AbortController().signal, () => {}, h.source, h.native.state().revision,
    async () => {throw new Error('registration removed');});
  const review = h.reviews.getSnapshot();
  assert.ok(review?.request.kind === 'permissions');
  h.reviews.decide(review.id, {allow:true});
  await assert.rejects(pending, /registration removed/);
  assert.equal(admitted, false);
});
