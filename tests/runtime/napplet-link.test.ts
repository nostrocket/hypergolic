import {createNappletDiagnostics} from '../../src/runtime/napplet-diagnostics.ts';
import { WorkspaceViews } from '../../src/shell/workspace-views.ts';
import { setup as setupStorage, registration as storageRegistration } from '../storage/harness.ts';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import test, { before } from 'node:test';
import { naddrEncode } from 'nostr-tools/nip19';
import { finalizeEvent, getPublicKey } from 'nostr-tools/pure';
import { createNappletLinkBroker } from '../../src/links/napplet-link-broker.ts';
import { publishedOpenFailureText } from '../../src/napplets/published-open-failure.ts';
import { PublishedLoadError } from '../../src/napplets/loader.ts';
import { PublishedTransferError } from '../../src/napplets/native-transfer.ts';
import { descriptorForPublishedArtifact } from '../../src/napplets/published-host-input.ts';
import { resolveNappletLink } from '../../src/napplets/resolve-link.ts';
import { verifyArtifact, verifyManifest, type VerifiedNappletArtifact } from '../../src/napplets/verified-artifact.ts';
import type { RoutingNativePort } from '../../src/routing/routing-port.ts';
import { RoutingReviewService, type RoutingDecision } from '../../src/routing/routing-review.ts';
import { ReviewSlot } from '../../src/shell/review-slot.ts';
import type { TransitionSnapshot } from '../../src/security/identity-transition.ts';
import { bundledDescriptor, resolveBundledSession } from '../../src/shell/fixtures.ts';
import { emptyWorkspace, replacePublishedNapplet, focusNapplet, openNapplet, showOverview, type NappletDescriptor } from '../../src/shell/workspace.ts';
import { openWorkspaceController, type WorkspaceController } from '../../src/storage/workspace-controller.ts';
import type { NativeRegistration } from '../../src/runtime/capability-protocol.ts';

const secret = Uint8Array.from([...new Uint8Array(31), 7]);
const publisher = getPublicKey(secret);
const appId = 'open-test';
const address = naddrEncode({ kind: 35129, pubkey: publisher, identifier: appId });
const html = new TextEncoder().encode('<!doctype html><html lang="en"><head></head><body>Test</body></html>');
const hash = createHash('sha256').update(html).digest('hex');
const signed = finalizeEvent({ kind: 35129, created_at: 1_700_000_001, content: 'Open test',
  tags: [['d', appId], ['title', 'Open test title'], ['x', hash], ['server', 'https://blossom.example.org/'], ['R', 'relay'], ['O', 'pow'], ['O', 'keys']] }, secret);
const wire = { id: signed.id, pubkey: signed.pubkey, created_at: signed.created_at, kind: signed.kind,
  tags: signed.tags.map(tag => [...tag]), content: signed.content, sig: signed.sig };
let artifact: VerifiedNappletArtifact;
const source = bundledDescriptor('napplet-discovery', 1, '11111111-1111-4111-8111-111111111111');
let target: NappletDescriptor;
const targetGeneration = 'mounted-target';
const user = 'b'.repeat(64);
const registration = { ...resolveBundledSession(source), user, epoch: 1, generation: 'source-generation', sessionId: source.id };
const request = { type: 'link.open', id: 'guest-request', url: 'nostr:' + address };
before(async () => {
  artifact = await verifyArtifact(await verifyManifest(resolveNappletLink(address), wire), html);
  target = descriptorForPublishedArtifact(artifact, '22222222-2222-4222-8222-222222222222');
});

async function until(predicate: () => boolean) {
  for (let attempt = 0; attempt < 50; attempt++) {
    if (predicate()) return;
    await delay(10);
  }
  assert.fail('condition was never reached');
}

function subscriptions() {
  const listeners = new Set<() => void>();
  return {
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    emit() { listeners.forEach(listener => listener()); },
  };
}

function setup(initial = openNapplet(emptyWorkspace(), source), reviews = new RoutingReviewService(), persisted?: WorkspaceController, caller: NativeRegistration = registration) {
  let workspace = initial;
  let allowUpdate = false;
  let swapApproved = false;
  const closed: string[] = [];
  let revision = 2;
  let focusRevision = 7;
  let available = true;
  const publications = new Map([[request.url, {artifact, target}]]);
  const mounted = new Set<string>();
  let focused: string | null = null;
  const lookups: { address: string; networkReadGranted?: boolean }[] = [];
  let staged = 0;
  let hasRoom = true;
  let admit = true;
  const residents = new Set<string>();
  const capacity: ('cards' | 'views')[] = [];
  let openOverview: (() => void) | undefined;
  let stageError: PublishedTransferError | null = null;
  let offline = false;
  let paused: Promise<void> | null = null;
  let lookupError: PublishedLoadError | null = null;
  const discarded: string[] = [];
  const changes = subscriptions(), lifecycle = subscriptions(), account = subscriptions();
  const controller: WorkspaceController = persisted ?? {
    views: new WorkspaceViews(initial),
    getSnapshot: () => ({ workspace, saving: false, unsaved: null, error: null }), subscribe: changes.subscribe,
    canLoadView: ids => hasRoom || ids.some(id => residents.has(id)),
    admitView: id => admit && (hasRoom || residents.has(id)),
    change: state => { workspace = state; changes.emit(); }, acceptUpdate: async () => { throw Error('Unexpected update'); }, flush: async () => {},
    retry() {}, freeze() {}, resume() {}, revoke() {},
  };
  const transition = { phase: 'ready', session: { workspace: controller, epoch: 1, vault: { selectedPubkey: user } } } as TransitionSnapshot;
  const native: RoutingNativePort = {
    state: () => ({ user, epoch: 1, revision, available, ownerAvailable: true, foreground: available }),
    mayDeliver: (generation, candidate, domain) => available && generation === registration.generation && candidate === revision && (domain === 'link' && caller.domains.includes('link')),
    mayReview: generation => generation === focused && available,
    reviewRevision: generation => generation === registration.generation ? focusRevision : null,
    send: () => false, newChannelId: () => '33333333-3333-4333-8333-333333333333', subscribe: lifecycle.subscribe,
  };
  const answers: unknown[] = [];
  const held = new Map<string, string>(), responses = new Map<string, unknown>();
  const broker = createNappletLinkBroker({
    beforeClose: id => closed.push(id),
    identity: { getSnapshot: () => transition, subscribe: account.subscribe }, reviews, native, reportCapacity: (reason, choose) => { capacity.push(reason); openOverview = choose; },
    capability: {
      take: token => held.get(token) ?? null, isActive: token => held.has(token),
      finish: (token, response) => {
        held.delete(token);
        const reply = response === null ? null : JSON.parse(response).response;
        responses.set(token, reply?.id === 'guest-request' ? reply.error ?? reply.status : reply);
      },
    },
    runtime: () => ({
      
      async resolveNappletLink(link, _signal, active, networkReadGranted, waiting) {
        lookups.push({ address: link, networkReadGranted });
        if (paused) {
          if (offline) waiting?.(true);
          try { await paused; } finally { if (offline) waiting?.(false); }
        }
        if (lookupError) throw lookupError;
        active();
        return publications.get(link)?.artifact ?? artifact;
      },
      ...(allowUpdate ? updatePorts() : {}),
      async prepareNappletLink(candidate, _signal, active, review, existing) {
        const publication = [...publications.values()].find(value => value.artifact === candidate);
        assert.ok(publication);
        if (!await review(true)) throw new Error('Consent declined');
        active();
        if (stageError) throw stageError;
        staged++;
        return existing ?? publication.target;
      },
      publishedReadyGeneration: session => mounted.has(session.id) ? targetGeneration + session.id : null,
      discardPublished: id => { discarded.push(id); },
    }),
  });
  function updatePorts(): Required<import('../../src/links/link-update.ts').LinkUpdateRuntime> {
    return {
      async prepareLinkUpdate(previous, exact, _signal, active, ask, _consent, network) {
        active();
        assert.equal(network,true);
        assert.equal(exact.manifest.eventId,target.eventId);
        const answer = await ask({publisher, appId, previousEventId:previous.eventId!, previousVersion:previous.version,
          nextEventId:signed.id,nextVersion:target.version,domains:['relay'],optionalDomains:['keys','pow']});
        answers.push(answer);
        if (!answer) return null;
        active();
        return swapApproved ? {...target, eventId:'e'.repeat(64)} : target;
      },
      async commitPublishedUpdate(previous, next, active) {
        active();
        const old = workspace.sessions.find(item=>item.appId===previous.appId) ?? previous;
        controller.change(replacePublishedNapplet(workspace,old.id,next));
      },
    };
  }
  const diagnostics=createNappletDiagnostics();
  const run = (token: string, options: { message?: unknown; origin?: typeof registration; source?: typeof source } = {}) => {
    held.set(token, JSON.stringify({
      registration: options.origin ?? caller,
      request: JSON.stringify({ type: 'routing.call', id: token, message: options.message ?? request, revision: 2, focusRevision: 7 }),
    }));
    return broker.dispatch(token, { diagnostics, registration: caller, assertActive() {} }, options.source ?? source);
  };
  const review = async () => {
    await until(() => reviews.getSnapshot() !== null);
    return reviews.getSnapshot()!;
  };
  const decide = (id: string, allow: boolean, choices: Partial<RoutingDecision> = {}) => reviews.decide(id, { allow, ...choices });
  return {
    answers, diagnostics, run, review, decide, reviews, responses, discarded, controller, transition, closed,
    allowUpdate(swap=false) {allowUpdate=true; swapApproved=swap;},
    state: () => controller.getSnapshot().workspace, staged: () => staged, lookups,
    capacity, chooseOverview: () => openOverview?.(), fillViews: () => { hasRoom = false; }, refuseAdmission: () => { admit = false; },
    async addPublication(identifier: string) {
      const url = 'nostr:' + naddrEncode({kind: 35129, pubkey: publisher, identifier});
      const body = new TextEncoder().encode(`<!doctype html><html><head></head><body>${identifier}</body></html>`);
      const bodyHash = createHash('sha256').update(body).digest('hex');
      const event = finalizeEvent({kind: 35129, created_at: 1_700_000_001, content: identifier,
        tags: [['d', identifier], ['title', identifier], ['x', bodyHash]]}, secret);
      const verified = await verifyArtifact(await verifyManifest(resolveNappletLink(url), JSON.parse(JSON.stringify(event))), body);
      const descriptor = descriptorForPublishedArtifact(verified, crypto.randomUUID());
      publications.set(url, {artifact: verified, target: descriptor});
      return {url, descriptor};
    },
    returnToSource: () => { focused = null; controller.change(focusNapplet(controller.getSnapshot().workspace, source.id)); },
    ready: (id = target.id) => { mounted.add(id); residents.add(id); lifecycle.emit(); },
    focusTarget: (id = target.id) => { focused = targetGeneration + id; lifecycle.emit(); },
    overview: () => controller.change(showOverview(controller.getSnapshot().workspace)),
    unfocus: (notify = true) => { focusRevision++; if (notify) lifecycle.emit(); },
    background: () => { available = false; revision++; lifecycle.emit(); },
    holdLookup: (promise: Promise<void>, disconnected = false) => { paused = promise; offline = disconnected; },
    failLookup: (error: PublishedLoadError | null) => { lookupError = error; },
    failStage: () => { stageError = new PublishedTransferError(); },
  };
}

test('the actual bundled source opens a verified exact cold target after review and native focus', {timeout: 2000}, async () => {
  const env = setup();
  const pending = env.run('open');
  const review = await env.review();
  assert.deepEqual(env.lookups, [{address: request.url, networkReadGranted: true}]);
  assert.equal(review.request.kind, 'published-open');
  if (review.request.kind !== 'published-open') return;
  assert.deepEqual(review.request.source, source);
  assert.equal(review.request.target.publisher, publisher);
  assert.equal(review.request.target.eventId, artifact.manifest.eventId);
  assert.deepEqual(review.request.target.metadata, {
    title: 'Open test title', description: 'Open test', reference: address,
    version: artifact.aggregateHash, htmlHash: artifact.htmlHash,
  });
  assert.equal(Object.isFrozen(review.request.target.metadata), true);
  assert.deepEqual(review.request.target.requiredDomains, ['relay']);
  assert.deepEqual(review.request.target.optionalDomains, ['keys', 'pow']);
  assert.deepEqual(review.request.target.unsupportedOptionalDomains, ['pow']);
  assert.equal(review.request.changesAccess, true);
  assert.equal(env.staged(), 0);
  await env.run('second');
  assert.equal(env.responses.get('second'), 'blocked-by-policy');
  env.decide(review.id, true);
  await until(() => env.state().focusedId === target.id);
  env.ready();
  await delay(70);
  assert.equal(env.responses.has('open'), false);
  env.focusTarget();
  await pending;
  assert.equal(env.responses.get('open'), 'opened');
  const timing=env.diagnostics.snapshot().find(row=>row.title==='Napplet opened');
  assert.match(timing!.detail,/Admission .*Resolution .*Review .*Preparation .*Startup /);
  assert.ok(![address,publisher,appId].some(privateData=>JSON.stringify(timing).includes(privateData)));
  assert.deepEqual(env.state().sessions, [source, target]);
  assert.deepEqual(env.discarded, []);
});

test('exact mounted pins are reviewed and reused, different saved revisions keep their pin', {timeout: 2000}, async () => {
  const initial = openNapplet(openNapplet(emptyWorkspace(), target), source);
  const existing = setup(initial);
  existing.ready();
  existing.fillViews();
  const pending = existing.run('open');
  const review = await existing.review();
  assert.equal(review.request.kind, 'published-open');
  if (review.request.kind !== 'published-open') return;
  assert.deepEqual(review.request.target.optionalDomains, ['keys', 'pow']);
  assert.equal(review.request.changesAccess, false);
  existing.decide(review.id, true);
  existing.focusTarget();
  await pending;
  assert.equal(existing.responses.get('open'), 'opened');
  assert.equal(existing.staged(), 0);
  assert.equal(existing.state().sessions.length, 2);
  const other = setup(openNapplet(openNapplet(emptyWorkspace(), {...target, eventId: '9'.repeat(64)}), source));
  await other.run('conflict');
  assert.equal(other.responses.get('conflict'), 'blocked-by-policy');
  assert.equal(other.reviews.getSnapshot(), null);
  const notice = other.reviews.linkFeedback.getSnapshot();
  assert.match(notice?.message ?? '', /different revision/);
  assert.equal(notice?.action?.label, 'All napplets');
  notice!.action!.perform();
  assert.equal(other.state().overview, true);
  assert.equal(other.reviews.linkFeedback.getSnapshot(), null);
  assert.equal(other.staged(), 0);
});

test('a conflict with a closed Home pin offers Home and keeps the saved revision', async () => {
  const saved = {...target, eventId: '9'.repeat(64)};
  const env = setup({...openNapplet(emptyWorkspace(), source), pins: [saved]});
  await env.run('home-conflict');
  const action = env.reviews.linkFeedback.getSnapshot()?.action;
  assert.equal(action?.label, 'Home');
  action?.perform();
  assert.equal(env.state().home, true);
  assert.deepEqual(env.state().pins, [saved]);
  assert.equal(env.responses.get('home-conflict'), 'blocked-by-policy');
  assert.equal(env.staged(), 0);
});

test('a stale pin conflict notice cannot change focus', async () => {
  const env = setup(openNapplet(openNapplet(emptyWorkspace(), {...target, eventId: '9'.repeat(64)}), source));
  await env.run('conflict');
  const notice = env.reviews.linkFeedback.getSnapshot();
  assert.ok(notice?.action);
  env.unfocus();
  notice.action.perform();
  assert.equal(env.state().overview, false);
  assert.equal(env.staged(), 0);
});

test('signed lookup outcomes stop before review and never substitute a target', async () => {
  for (const code of [
    'PUBLISHED_REVISION_CONFLICT', 'PUBLISHED_NOT_FOUND', 'PUBLISHED_UNSUPPORTED_MANIFEST',
    'PUBLISHED_LOOKUP_UNAVAILABLE', 'PUBLISHED_NO_DOWNLOAD_SERVER', 'PUBLISHED_DOWNLOAD_UNAVAILABLE', 'PUBLISHED_HASH_MISMATCH', 'PUBLISHED_INVALID_HTML', 'PUBLISHED_LOAD_FAILED',
  ] as const) {
    const env = setup();
    env.failLookup(new PublishedLoadError(code));
    await env.run('lookup');
    const notice = env.reviews.linkFeedback.getSnapshot();
    assert.equal(notice?.origin.generation, registration.generation);
    assert.equal(notice?.message, publishedOpenFailureText(new PublishedLoadError(code)));
    assert.equal(env.responses.get('lookup'), 'blocked-by-policy');
    assert.equal(env.reviews.getSnapshot(), null);
    assert.equal(env.staged(), 0);
  }
});

test('invalid source, forged native generation and stale native focus cannot reach lookup', async () => {
  const env = setup();
  await env.run('source', { source: { ...source, title: 'Forged entry' } });
  await env.run('generation', { origin: { ...registration, generation: 'other-generation' } });
  env.unfocus();
  await env.run('focus');
  assert.deepEqual([...env.responses.values()], [null, null, 'blocked-by-policy']);
  assert.equal(env.lookups.length, 0);
});

test('denial and focus loss during review leave the source intact', {timeout: 2000}, async () => {
  const rejected = setup();
  const first = rejected.run('reject');
  rejected.decide((await rejected.review()).id, false);
  await first;
  assert.equal(rejected.responses.get('reject'), 'user-denied');
  assert.equal(rejected.staged(), 0);
  const revoked = setup();
  const second = revoked.run('blur');
  const review = await revoked.review();
  revoked.unfocus();
  revoked.decide(review.id, true);
  await second;
  assert.equal(revoked.responses.get('blur'), 'blocked-by-policy');
  assert.equal(revoked.reviews.getSnapshot(), null);
  assert.deepEqual(revoked.state().sessions, [source]);
});

test('a pending link can be cancelled from the connection notice before any review', async () => {
  const env = setup();
  const resume = Promise.withResolvers<void>();
  env.holdLookup(resume.promise, true);
  const pending = env.run('waiting');
  await new Promise(resolve => setImmediate(resolve));
  const notice = env.reviews.linkFeedback.getSnapshot();
  assert.equal(notice?.action?.label, 'Cancel');
  notice.action.perform();
  resume.resolve();
  await pending;
  assert.equal(env.responses.get('waiting'), 'user-denied');
  assert.equal(env.reviews.linkFeedback.getSnapshot(), null);
  assert.equal(env.reviews.getSnapshot(), null);
  assert.equal(env.staged(), 0);
});

test('background after a held lookup suppresses the late result', async () => {
  const env = setup();
  let resume!: () => void;
  env.holdLookup(new Promise<void>(resolve => { resume = resolve; }));
  const pending = env.run('open');
  env.background();
  resume();
  await pending;
  assert.equal(env.responses.get('open'), null);
  assert.equal(env.reviews.getSnapshot(), null);
  assert.equal(env.staged(), 0);
});

test('leaving a committed target before readiness revokes the staged view', {timeout: 2000}, async () => {
  const env = setup();
  const pending = env.run('open');
  env.decide((await env.review()).id, true);
  await until(() => env.state().focusedId === target.id);
  env.overview();
  env.ready();
  env.focusTarget();
  await pending;
  assert.equal(env.responses.get('open'), 'blocked-by-policy');
  assert.deepEqual(env.discarded, [target.id]);
  assert.deepEqual(env.state().sessions, [source]);
  assert.equal(env.state().overview, true);
});

test('a verified event from a different coordinate cannot reach review from a named link', async () => {
  for (const coordinate of [
    { kind: 35129, pubkey: user, identifier: appId },
    { kind: 35129, pubkey: publisher, identifier: 'different-app' },
  ]) {
    const env = setup();
    await env.run('substitute', { message: { ...request, url: 'nostr:' + naddrEncode(coordinate) } });
    assert.equal(env.responses.get('substitute'), 'blocked-by-policy');
    assert.equal(env.reviews.getSnapshot(), null);
    assert.equal(env.staged(), 0);
  }
});


test('a native review that arrives during exact discovery lookup returns busy before staging', async t => {
  let upload: {id: string; origin: typeof registration} | null = null;
  const inert = () => () => {};
  const slot = new ReviewSlot({getSnapshot: () => ({current: null}), subscribe: inert},
    {getSnapshot: () => ({current: upload}), subscribe: inert}, () => registration.epoch, inert);
  t.after(() => slot.dispose());
  const env = setup(undefined, new RoutingReviewService(slot));
  let resume = () => {};
  env.holdLookup(new Promise<void>(resolve => {resume = resolve;}));
  const pending = env.run('lookup-then-busy');
  await until(() => env.lookups.length === 1);
  upload = {id: 'pending-upload', origin: registration};
  slot.refresh();
  resume();
  await pending;
  assert.equal(env.responses.get('lookup-then-busy'), 'blocked-by-policy');
  assert.match(env.reviews.linkFeedback.getSnapshot()?.message ?? '', /waiting for review/);
  assert.equal(env.reviews.getSnapshot(), null);
  assert.equal(env.staged(), 0);
  assert.deepEqual(env.state().sessions.map(session => session.id), [source.id]);
  assert.ok(slot.owns('upload', upload.id));
});


test('an exact transfer failure after approval reports staging without opening a target', async () => {
  const env = setup();
  env.failStage();
  const pending = env.run('failed-stage');
  const review = await env.review();
  env.decide(review.id, true);
  await pending;
  assert.equal(env.responses.get('failed-stage'), 'blocked-by-policy');
  assert.match(env.reviews.linkFeedback.getSnapshot()?.message ?? '', /verified the file but could not prepare/);
  assert.equal(env.staged(), 0);
  assert.deepEqual(env.state().sessions, [source]);
});


test('a full workspace reports its exact capacity without starting a review', async () => {
  let full = emptyWorkspace();
  for (let index = 0; index < 63; index++) {
    full = openNapplet(full, {...target, id: 'other-view-' + index, appId: 'other-' + index});
  }
  const env = setup(openNapplet(full, source));
  await env.run('full');
  assert.equal(env.responses.get('full'), 'blocked-by-policy');
  assert.deepEqual(env.capacity, ['cards']);
  assert.equal(env.lookups.length, 0);
  assert.equal(env.reviews.getSnapshot(), null);
  assert.equal(env.staged(), 0);
});


test('a ninth link open at live-view capacity returns before lookup, review, staging or focus', {timeout: 1000}, async () => {
  const env = setup();
  env.fillViews();
  await env.run('ninth');
  assert.deepEqual(env.capacity, ['views']);
  assert.equal(env.responses.get('ninth'), 'blocked-by-policy');
  assert.equal(env.lookups.length, 0);
  assert.equal(env.reviews.getSnapshot(), null);
  assert.equal(env.staged(), 0);
  assert.deepEqual(env.state().sessions, [source]);
});

test('capacity feedback offers overview while the same caller still has focus', async () => {
  const env = setup();
  env.fillViews();
  await env.run('full');
  assert.equal(env.state().overview, false);
  env.chooseOverview();
  assert.equal(env.state().overview, true);
  const stale = setup();
  stale.fillViews();
  await stale.run('full');
  stale.unfocus();
  stale.chooseOverview();
  assert.equal(stale.state().overview, false);
});

test('the link broker shares the eight resident slots with the real workspace controller', {timeout: 2000}, async t => {
  const {database} = await setupStorage(t);
  const controller = await openWorkspaceController(database.bindWorkspace(storageRegistration()), emptyWorkspace, () => {});
  const residents = Array.from({length: 7}, (_, index) => ({...target, id: 'resident-' + index, appId: 'resident-' + index}));
  for (const card of [...residents, source]) controller.change(openNapplet(controller.getSnapshot().workspace, card));
  await controller.flush();
  const env = setup(undefined, undefined, controller);
  assert.equal(controller.views.getSnapshot().size, 8);
  await env.run('no-room');
  assert.equal(env.responses.get('no-room'), 'blocked-by-policy');
  assert.deepEqual(env.capacity, ['views']);
  assert.equal(env.lookups.length, 0);
  const suspended: string[] = [];
  const oldest = residents[0]!;
  const unbind = controller.views.bind({
    canSuspend: session => session.id === oldest.id,
    trySuspend: session => { if (session.id !== oldest.id) return false; suspended.push(session.id); return true; },
  });
  t.after(unbind);
  const open = env.run('make-room');
  const review = await env.review();
  assert.deepEqual(suspended, []);
  env.decide(review.id, true);
  await until(() => env.state().focusedId === target.id);
  env.ready();
  env.focusTarget();
  await open;
  assert.equal(env.responses.get('make-room'), 'opened');
  assert.deepEqual(suspended, [oldest.id]);
  assert.equal(env.state().sessions.length, 9);
  assert.equal(controller.views.getSnapshot().size, 8);
  assert.ok(controller.views.getSnapshot().has(source.id));
  assert.ok(controller.views.getSnapshot().has(target.id));
  assert.ok(!controller.views.getSnapshot().has(oldest.id));
});

test('losing room during review stops the approved link before staging', {timeout: 1000}, async () => {
  const env = setup();
  const pending = env.run('review-race');
  const review = await env.review();
  env.fillViews();
  env.decide(review.id, true);
  await pending;
  assert.deepEqual(env.capacity, ['views']);
  assert.equal(env.responses.get('review-race'), 'blocked-by-policy');
  assert.equal(env.staged(), 0);
  assert.deepEqual(env.discarded, []);
  assert.equal(env.state().focusedId, source.id);
});

test('a failed final admission discards staged bytes and keeps the original focus', {timeout: 1000}, async () => {
  const env = setup();
  const pending = env.run('commit-race');
  const review = await env.review();
  env.refuseAdmission();
  env.decide(review.id, true);
  await pending;
  assert.deepEqual(env.capacity, ['views']);
  assert.equal(env.responses.get('commit-race'), 'blocked-by-policy');
  assert.equal(env.staged(), 1);
  assert.deepEqual(env.discarded, [target.id]);
  assert.deepEqual(env.state().sessions, [source]);
  assert.equal(env.state().focusedId, source.id);
});

test('a changed native focus revision takes precedence over a late lookup diagnostic', async () => {
  const env = setup();
  let resume = () => {};
  env.holdLookup(new Promise<void>(resolve => {resume = resolve;}));
  const pending = env.run('stale-diagnostic');
  await until(() => env.lookups.length === 1);
  env.unfocus(false);
  env.failLookup(new PublishedLoadError('PUBLISHED_LOOKUP_UNAVAILABLE'));
  resume();
  await pending;
  assert.equal(env.responses.get('stale-diagnostic'), 'blocked-by-policy');
  assert.equal(env.reviews.linkFeedback.getSnapshot(), null);
  assert.equal(env.reviews.getSnapshot(), null);
});

for (const domains of [['link'], ['link', 'relay']]) test('published catalog named open with ' + domains.join(' + '), async () => {
  const catalog = { ...target, id: '44444444-4444-4444-8444-444444444444', appId: 'other-catalog' };
  const caller = { ...registration, fixture: 'published' as const, publisher: catalog.publisher,
    appId: catalog.appId, version: catalog.version, sessionId: catalog.id, instanceId: catalog.id, domains };
  const env = setup(openNapplet(emptyWorkspace(), catalog), undefined, undefined, caller);
  const message = {type: 'link.open', id: 'link1', url: 'nostr:' + address, options: {label: 'Untrusted title'}};
  const pending = env.run('portable', {message, source: catalog});
  const review = await env.review();
  assert.equal(review.request.kind, 'published-open');
  if (review.request.kind !== 'published-open') throw Error('Missing publication review');
  assert.equal(review.request.source.id, catalog.id);
  assert.equal(review.request.target.metadata.title, 'Open test title');
  assert.equal(review.request.target.eventId, signed.id);
  assert.deepEqual(env.lookups, [{address: message.url, networkReadGranted: domains.includes('relay')}]);
  env.decide(review.id, true);
  await until(() => env.state().focusedId === target.id);
  env.ready(); env.focusTarget();
  await pending;
  assert.deepEqual(env.responses.get('portable'), {type: 'link.open.result', id: 'link1', status: 'opened'});
  await env.run('private-pin', {source: catalog, message: {type: 'hypergolic.publishedOpen', id: 'old', address, expectedEventId: signed.id, action: 'pin'}});
  assert.equal(env.responses.get('private-pin'), null);
});

test('technical failures before review do not use a prompt allowance or disclose lookup outcomes', async () => {
  const env = setup();
  await env.run('invalid', {message: {...request, url: 'nostr:naddr1broken'}});
  assert.equal(env.responses.get('invalid'), 'invalid-url');
  assert.equal(env.lookups.length, 0);
  for (let i = 0; i < 4; i++) {
    env.failLookup(new PublishedLoadError('PUBLISHED_LOOKUP_UNAVAILABLE'));
    await env.run('failed-' + i);
    assert.equal(env.responses.get('failed-' + i), 'blocked-by-policy');
    assert.equal(env.reviews.getSnapshot(), null);
    assert.equal(env.reviews.linkFeedback.getSnapshot()?.review, undefined);
  }
  env.failLookup(null);
  const next = env.run('next');
  env.decide((await env.review()).id, false);
  await next;
  assert.equal(env.lookups.length, 5);
});

test('Discover opens four different signed publications within one minute, with a fresh review for each', {timeout: 10_000}, async () => {
  const env = setup();
  const names = ['report-globe', 'relay-isp', 'monitor', 'relay-hosting'];
  const start = performance.now();
  for (const name of names) {
    const {url, descriptor} = await env.addPublication(name);
    const opening = env.run(name, {message: {...request, id: name, url}});
    const {id, request: review} = await env.review();
    assert.ok(review.kind === 'published-open');
    assert.equal(review.target.appId, name);
    assert.equal(review.target.eventId, descriptor.eventId);
    env.decide(id, true);
    await until(() => env.state().focusedId === descriptor.id);
    env.ready(descriptor.id);
    env.focusTarget(descriptor.id);
    await opening;
    assert.deepEqual(env.responses.get(name), {type: 'link.open.result', id: name, status: 'opened'});
    env.returnToSource();
  }
  assert.ok(performance.now() - start < 60_000);
  assert.equal(env.lookups.length, 4);
  assert.equal(env.staged(), 4);
  assert.deepEqual(env.state().sessions.slice(1).map(session => session.appId).sort(), [...names].sort());
});

async function declineFirst(env: ReturnType<typeof setup>) {
  const first = env.run('first');
  env.decide((await env.review()).id, false);
  await first;
  assert.equal(env.responses.get('first'), 'user-denied');
}

test('a declined caller can offer one quiet destination and only the shell action starts its usual review', async () => {
  const env = setup();
  await declineFirst(env);
  const {url, descriptor} = await env.addPublication('second-target');
  const next = env.run('quiet', {message: {...request, url, options: {label: 'Untrusted label'}}});
  const offer = env.reviews.linkFeedback.getSnapshot();
  assert.ok(offer?.review);
  assert.match(offer.message, /second-target/);
  for (let i = 0; i < 8; i++) {
    const other = 'nostr:' + naddrEncode({kind: 35129, pubkey: publisher, identifier: 'different-' + i});
    await env.run('repeat-' + i, {message: {...request, url: other}});
    assert.equal(env.responses.get('repeat-' + i), 'blocked-by-policy');
    assert.equal(env.reviews.linkFeedback.getSnapshot(), offer);
    assert.equal(env.reviews.getSnapshot(), null);
  }
  assert.equal(env.lookups.length, 1);
  offer.review();
  offer.review();
  const review = await env.review();
  assert.ok(review.request.kind === 'published-open');
  assert.equal(review.request.target.eventId, descriptor.eventId);
  assert.equal(env.staged(), 0);
  env.decide(review.id, true);
  await until(() => env.state().focusedId === descriptor.id);
  env.ready(descriptor.id);
  env.focusTarget(descriptor.id);
  await next;
  assert.equal(env.responses.get('quiet'), 'opened');
  env.returnToSource();
  const last = env.run('last');
  const later = env.reviews.linkFeedback.getSnapshot();
  assert.ok(later?.review);
  offer.review();
  assert.equal(env.reviews.linkFeedback.getSnapshot(), later);
  later.dismiss();
  await last;
  assert.equal(env.responses.get('last'), 'blocked-by-policy');
  assert.equal(env.lookups.length, 2);
});

test('quiet review actions lose authority on blur, background, close or identity revocation', async () => {
  for (const revoke of [
    (env: ReturnType<typeof setup>) => env.unfocus(),
    (env: ReturnType<typeof setup>) => env.background(),
    (env: ReturnType<typeof setup>) => env.reviews.close(registration.generation),
    (env: ReturnType<typeof setup>) => env.reviews.cancelAll(),
  ]) {
    const env = setup();
    await declineFirst(env);
    const next = env.run('quiet');
    const offer = env.reviews.linkFeedback.getSnapshot();
    assert.ok(offer?.review);
    revoke(env);
    offer.review();
    await next;
    assert.equal(env.reviews.getSnapshot(), null);
    assert.equal(env.reviews.linkFeedback.getSnapshot(), null);
    assert.equal(env.lookups.length, 1);
  }
});

test('a caller pause covers replacement renderers but is scoped to its publisher, app and account session', async () => {
  const env = setup();
  await declineFirst(env);
  const feedback = env.reviews.linkFeedback;
  assert.ok(feedback.isPaused({...registration, generation: 'replacement'}));
  for (const other of [{publisher: user}, {appId: 'other'}, {user: publisher}, {epoch: 2}]) {
    assert.equal(feedback.isPaused({...registration, ...other}), false);
  }
});

test('two taps during lookup keep the original review and return results to the correct requests', async () => {
  const env = setup();
  let resume!: () => void;
  env.holdLookup(new Promise(resolve => { resume = resolve; }));
  const first = env.run('first');
  await until(() => env.lookups.length === 1);
  await env.run('duplicate', {message: {...request, id: 'duplicate-guest-id'}});
  assert.deepEqual(env.responses.get('duplicate'), {type: 'link.open.result', id: 'duplicate-guest-id', status: 'denied', error: 'blocked-by-policy'});
  assert.equal(env.reviews.linkFeedback.getSnapshot(), null);
  assert.equal(env.lookups.length, 1);
  resume();
  env.decide((await env.review()).id, false);
  await first;
  assert.equal(env.responses.get('first'), 'user-denied');
  assert.equal(env.reviews.getSnapshot(), null);
});

test('an unanswered quiet action expires silently and cannot open a late review', async t => {
  const env = setup();
  await declineFirst(env);
  t.mock.timers.enable({apis: ['setTimeout']});
  const quiet = env.run('quiet');
  const offer = env.reviews.linkFeedback.getSnapshot();
  assert.ok(offer?.review);
  t.mock.timers.tick(120_000);
  await quiet;
  offer.review();
  assert.equal(env.reviews.linkFeedback.getSnapshot(), null);
  assert.equal(env.responses.get('quiet'), 'blocked-by-policy');
  assert.equal(env.reviews.getSnapshot(), null);
  assert.equal(env.lookups.length, 1);
});

for (const scenario of ['closed','other-card-id','decline','changed','blur']) {
  test('Discover reviews an exact pin update before replacement · '+scenario, {timeout:3500}, async () => {
    const saved = {...target,id:'saved',eventId:'9'.repeat(64),version:'8'.repeat(64)};
    const initial = scenario === 'other-card-id' ? openNapplet(emptyWorkspace(),{...saved,id:'card'}) : emptyWorkspace();
    const env = setup({...openNapplet(initial,source),pins:[saved]});
    env.allowUpdate(scenario === 'changed');
    const pending = env.run('discover-update');
    const item = await env.review();
    assert.equal(item.request.kind,'published-update');
    assert.equal(env.state().pins?.[0],saved);
    if (scenario === 'blur') env.unfocus();
    else env.decide(item.id,scenario !== 'decline',scenario === 'closed' ? {keepSecrets:true} : {});
    env.ready(); env.focusTarget();
    await pending;
    if (scenario === 'closed') assert.deepEqual(env.answers,[{keepSecrets:true}]);
    const accepted = scenario === 'closed' || scenario === 'other-card-id';
    assert.equal(env.state().pins?.[0]?.eventId,accepted ? signed.id : saved.eventId);
    assert.equal(env.state().focusedId,accepted ? target.id : source.id);
    assert.deepEqual(env.closed,scenario === 'other-card-id' ? ['card'] : []);
    assert.equal(env.responses.get('discover-update'),accepted ? 'opened' :
      scenario === 'decline' ? 'user-denied' : 'blocked-by-policy');
  });
}
