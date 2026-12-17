import test from 'node:test';
import assert from 'node:assert/strict';
import { finalizeEvent, getPublicKey } from 'nostr-tools/pure';
import { naddrEncode } from 'nostr-tools/nip19';
import { resolveNappletLink } from '../../src/napplets/resolve-link.ts';
import { verifyArtifact, verifyManifest } from '../../src/napplets/verified-artifact.ts';
import { assertVerifiedNappletAdmission, FirstOpenConsentError, requestFirstOpenConsent, publishedCapabilityCompatibility } from '../../src/napplets/first-open-consent.ts';
import {hasReviewedDataFingerprint} from '../../src/runtime/reviewed-data-access.ts';
import { stageAdmittedPublishedArtifact } from '../../src/napplets/admitted-transfer.ts';
import { descriptorForPublishedArtifact, publishedHostInput } from '../../src/napplets/published-host-input.ts';
import type { NativePublishedTransferPort } from '../../src/napplets/native-transfer.ts';
import {openShellDatabase} from '../../src/storage/database.ts';
import { registration, setup } from '../storage/harness.ts';

const SECRET = new Uint8Array(32); SECRET[31] = 11;
const publisher = getPublicKey(SECRET);
const user = '12'.repeat(32);
const html = new TextEncoder().encode('<!doctype html><html><head><title>Consent test</title></head><body>ok</body></html>');
const hex = (bytes: Uint8Array) => Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
async function sha(bytes: Uint8Array): Promise<string> { return hex(new Uint8Array(await crypto.subtle.digest('SHA-256', Uint8Array.from(bytes)))); }
async function artifact(required = ['theme'], optional?: string[]) {
  const htmlHash = await sha(html), aggregate = await sha(new TextEncoder().encode(`${htmlHash} /index.html\n`));
  const tags = optional === undefined ? [
    ['path', '/index.html', htmlHash], ['x', aggregate, 'aggregate'],
    ...required.map(domain => ['requires', domain]),
  ] : [['x', htmlHash], ...required.map(domain => ['R', domain]), ...optional.map(domain => ['O', domain])];
  const event = finalizeEvent({ kind: 35129, created_at: 1_800_000_000, content: optional ? 'Modern hello' : '',
    tags: [['d', 'hello'], ...tags] }, SECRET);
  const coordinate = resolveNappletLink(naddrEncode({ kind: 35129, pubkey: publisher, identifier: 'hello' }));
  return verifyArtifact(await verifyManifest(coordinate, JSON.parse(JSON.stringify(event))), html);
}
function deferred() { let resolve!: () => void; const promise = new Promise<void>(done => { resolve = done; }); return { promise, resolve }; }
const control = (database: Awaited<ReturnType<typeof setup>>['database'], active: { value: boolean } = { value: true }) => {
  const owner = registration({ user, publisher, appId: 'hello', assertActive: () => { if (!active.value) throw new Error('revoked'); } });
  return { owner, storage: database.bindApp(owner).port };
}

test('only explicit trusted review persists the exact publisher, signed coordinate and capabilities', async t => {
  const { database } = await setup(t); const { owner, storage } = control(database);
  const candidate = await artifact(); let seen: unknown;
  const admission = await requestFirstOpenConsent(candidate, owner, storage, new AbortController().signal, owner.assertActive,
    async request => { seen = request; return true; });
  assert.deepEqual(seen, { user, publisher, appId: 'hello', eventId: candidate.manifest.eventId,
    metadata: { legacyManifest: true, title: 'hello', description: '', reference: naddrEncode({ kind: 35129, pubkey: publisher, identifier: 'hello' }),
      version: candidate.aggregateHash, htmlHash: candidate.htmlHash },
    domains: ['theme'], unsupportedDomains: [], optionalDomains: [], unsupportedOptionalDomains: [] });
  assert.equal(Object.isFrozen(seen), true);
  assert.deepEqual((await storage.readAccessGrant())?.domains, ['theme']);
  assertVerifiedNappletAdmission(admission, candidate);
  const reopened = await requestFirstOpenConsent(candidate, owner, storage, new AbortController().signal, owner.assertActive,
    async () => { assert.fail('an exact existing grant must reopen silently'); });
  assertVerifiedNappletAdmission(reopened, candidate);
});

test('legacy format review cannot reuse a grant replaced while the prompt is open', async t => {
  const {database} = await setup(t);
  const {owner, storage} = control(database);
  const candidate = await artifact();
  const signal = new AbortController().signal;
  await requestFirstOpenConsent(candidate, owner, storage, signal, owner.assertActive, async () => true);
  const grant = await storage.readAccessGrant();
  assert.ok(grant);
  await assert.rejects(requestFirstOpenConsent(candidate, owner, storage, signal, owner.assertActive, async request => {
    assert.equal(request.metadata.legacyManifest, true);
    await storage.replaceAccessGrant([], grant.revision, {}, 'changed');
    return true;
  }, 'direct-open'), FirstOpenConsentError);
});

test('denial, changed capabilities, and structural lookalikes cannot admit', async t => {
  const { database } = await setup(t); const { owner, storage } = control(database);
  const candidate = await artifact(); let prompts = 0;
  await assert.rejects(requestFirstOpenConsent(candidate, owner, storage, new AbortController().signal, owner.assertActive,
    async () => { prompts++; return false; }), FirstOpenConsentError);
  assert.equal(await storage.readAccessGrant(), null);
  await assert.rejects(requestFirstOpenConsent({ ...candidate }, owner, storage, new AbortController().signal, owner.assertActive,
    async () => { prompts++; return true; }));
  assert.equal(prompts, 1);
  const first = await requestFirstOpenConsent(candidate, owner, storage, new AbortController().signal, owner.assertActive,
    async () => { prompts++; return true; });
  const changed = await artifact(['theme', 'storage']);
  const changedAdmission = await requestFirstOpenConsent(changed, owner, storage, new AbortController().signal, owner.assertActive,
    async request => { prompts++; assert.deepEqual(request.domains, ['storage', 'theme']); return true; });
  assert.equal(prompts, 3);
  assert.deepEqual((await storage.readAccessGrant())?.domains, ['storage', 'theme']);
  assert.throws(() => assertVerifiedNappletAdmission(first, changed));
  assertVerifiedNappletAdmission(changedAdmission, changed);
});

test('frozen review snapshot prevents domain mutation before persistence', async t => {
  const { database } = await setup(t); const { owner, storage } = control(database); const candidate = await artifact();
  await requestFirstOpenConsent(candidate, owner, storage, new AbortController().signal, owner.assertActive, async request => {
    assert.throws(() => (request.domains as string[]).push('sign'));
    assert.throws(() => { (request as { appId: string }).appId = 'other'; });
    return true;
  });
  assert.deepEqual((await storage.readAccessGrant())?.domains, ['theme']);
});

test('owner mutation and abort while the trusted review is open deny without writing', async t => {
  const { database } = await setup(t); const { owner, storage } = control(database); const candidate = await artifact();
  const ownerGate = deferred(), ownerPrompted = deferred();
  const mutableOwner = owner as { user: string; publisher: string; appId: string; assertActive: () => void };
  const ownerPending = requestFirstOpenConsent(candidate, owner, storage, new AbortController().signal, owner.assertActive, async () => {
    ownerPrompted.resolve(); await ownerGate.promise; return true;
  });
  await ownerPrompted.promise; mutableOwner.appId = 'substituted'; ownerGate.resolve();
  await assert.rejects(ownerPending, FirstOpenConsentError);
  mutableOwner.appId = 'hello';

  const controller = new AbortController(), abortGate = deferred(), abortPrompted = deferred();
  const abortPending = requestFirstOpenConsent(candidate, owner, storage, controller.signal, owner.assertActive, async () => {
    abortPrompted.resolve(); await abortGate.promise; return true;
  });
  await abortPrompted.promise; controller.abort(); abortGate.resolve();
  await assert.rejects(abortPending, FirstOpenConsentError);
  assert.equal(await storage.readAccessGrant(), null);
});

test('concurrent stale review loses the revision compare-and-swap', async t => {
  const { database } = await setup(t); const { owner, storage } = control(database); const candidate = await artifact();
  const gate = deferred(), both = deferred(); let reviews = 0;
  const review = async () => { reviews++; if (reviews === 2) both.resolve(); await gate.promise; return true; };
  const first = requestFirstOpenConsent(candidate, owner, storage, new AbortController().signal, owner.assertActive, review);
  const second = requestFirstOpenConsent(candidate, owner, storage, new AbortController().signal, owner.assertActive, review);
  await both.promise; gate.resolve();
  const settled = await Promise.allSettled([first, second]);
  assert.equal(settled.filter(result => result.status === 'fulfilled').length, 1);
  assert.equal(settled.filter(result => result.status === 'rejected' && result.reason instanceof FirstOpenConsentError).length, 1);
  assert.deepEqual((await storage.readAccessGrant())?.domains, ['theme']);
});

test('identity revocation during review prevents persistence and invalidates existing admission', async t => {
  const { database } = await setup(t); const active = { value: true }; const { owner, storage } = control(database, active);
  const candidate = await artifact(); const gate = deferred(), prompted = deferred();
  const pending = requestFirstOpenConsent(candidate, owner, storage, new AbortController().signal, owner.assertActive, async () => {
    prompted.resolve(); await gate.promise; return true;
  });
  await prompted.promise; active.value = false; gate.resolve();
  await assert.rejects(pending, FirstOpenConsentError);
  assert.equal(await storage.readAccessGrant().catch(() => null), null);

  active.value = true;
  const admission = await requestFirstOpenConsent(candidate, owner, storage, new AbortController().signal, owner.assertActive, async () => true);
  active.value = false;
  assert.throws(() => assertVerifiedNappletAdmission(admission, candidate), FirstOpenConsentError);
});

test('native staging refuses a forged admission and revokes an upload after identity changes', async t => {
  const { database } = await setup(t); const live = { value: true }; const { owner, storage } = control(database, live);
  const candidate = await artifact();
  const calls: string[] = [];
  const native: NativePublishedTransferPort = {
    registerPublishedSession: () => true,
    beginPublishedArtifact: () => { calls.push('begin'); return 'upload'; },
    appendPublishedArtifact: () => { calls.push('append'); live.value = false; return true; },
    finishPublishedArtifact: () => { calls.push('finish'); return 'handle'; },
    cancelPublishedArtifact: () => { calls.push('cancel'); },
    revokePublishedSession: () => { calls.push('revoke'); },
    revokeAllPublishedArtifacts: () => {},
  };


  await assert.rejects(stageAdmittedPublishedArtifact({}, candidate, 'session_1', native,
    new AbortController().signal, owner.assertActive));
  assert.deepEqual(calls, []);
  const admission = await requestFirstOpenConsent(candidate, owner, storage,
    new AbortController().signal, owner.assertActive, async () => true);
  await assert.rejects(stageAdmittedPublishedArtifact(admission, candidate, 'session_1', native,
    new AbortController().signal, owner.assertActive));
  assert.deepEqual(calls, ['begin', 'append', 'cancel']);
});

test('saved current-profile grants retain exact prior authority until Common is explicitly reviewed', async t => {
  const {database} = await setup(t);
  const {owner,storage} = control(database);
  const required = ['common','identity','keys','media','outbox','theme'];
  const candidate = await artifact(required,[]);
  const prior = publishedCapabilityCompatibility(required,[],'before-common');
  await storage.replaceAccessGrant(prior.grantedDomains,null,{},prior.review);
  const before = await storage.readAccessGrant();
  const signal = new AbortController().signal;
  const pinned = await requestFirstOpenConsent(candidate,owner,storage,signal,owner.assertActive,
    async () => assert.fail('saved exact pin must preserve old access'),'saved-pin');
  assert.equal(pinned.supportProfile,'before-common');
  assert.deepEqual(pinned.domains,['identity','keys','media','outbox','theme']);
  assertVerifiedNappletAdmission(pinned,candidate);
  await assert.rejects(requestFirstOpenConsent(candidate,owner,storage,signal,owner.assertActive,async review => {
    assert.deepEqual(review.unsupportedDomains,[]);return false;
  }),FirstOpenConsentError);
  assert.deepEqual(await storage.readAccessGrant(),before);
  const admitted = await requestFirstOpenConsent(candidate,owner,storage,signal,owner.assertActive,async()=>true);
  assert.deepEqual(admitted.domains,required);
  assert.equal(admitted.supportProfile,'current');
  assertVerifiedNappletAdmission(admitted,candidate);
});

test('unsupported names remain warning-only and a changed requested set or host profile requires review', async t => {
  const { database } = await setup(t); const { owner, storage } = control(database);
  const first = await artifact(['theme', 'camera', 'geo']);
  let prompts = 0;
  const accept = async (request: import('../../src/napplets/first-open-consent.ts').NappletConsentReview) => {
    prompts++; assert.deepEqual(request.unsupportedDomains, ['camera', 'geo']); return true;
  };
  const admitted = await requestFirstOpenConsent(first, owner, storage, new AbortController().signal, owner.assertActive, accept);
  assert.deepEqual(admitted.domains, ['theme']);
  assert.deepEqual((await storage.readAccessGrant())?.domains, ['theme']);
  await requestFirstOpenConsent(first, owner, storage, new AbortController().signal, owner.assertActive, accept);
  assert.equal(prompts, 1);
  const current = (await storage.readAccessGrant())!;
  const olderReview = JSON.stringify({profile: 'hypergolic-native-2026-10-13-v1',
    requested: ['camera', 'geo', 'theme'], domains: ['theme']});
  await storage.replaceAccessGrant(current.domains, current.revision, {}, olderReview);
  await assert.rejects(requestFirstOpenConsent(first, owner, storage, new AbortController().signal, owner.assertActive, async () => false),
    FirstOpenConsentError);
  assert.equal((await storage.readAccessGrant())?.supportReview, olderReview);
  await requestFirstOpenConsent(first, owner, storage, new AbortController().signal, owner.assertActive, accept);
  assert.equal(prompts, 2);
  const changed = await artifact(['theme', 'geo']);
  await requestFirstOpenConsent(changed, owner, storage, new AbortController().signal, owner.assertActive, async request => {
    prompts++; assert.deepEqual(request.unsupportedDomains, ['geo']); return true;
  });
  assert.equal(prompts, 3);
});


test('published Outbox requires fresh review of an older narrower support grant and denial cannot expand it', async t => {
  const {database} = await setup(t); const {owner, storage} = control(database);
  const candidate = await artifact(['outbox', 'relay', 'theme']);
  const previousReview = JSON.stringify({profile: 'hypergolic-native-2026-10-06-v1',
    requested: ['outbox', 'relay', 'theme'], domains: ['relay', 'theme']});
  await storage.replaceAccessGrant(['relay', 'theme'], null, {}, previousReview);
  let prompts = 0;
  await assert.rejects(requestFirstOpenConsent(candidate, owner, storage, new AbortController().signal, owner.assertActive,
    async request => {prompts++; assert.deepEqual(request.domains, ['outbox', 'relay', 'theme']); assert.deepEqual(request.unsupportedDomains, []); return false;}));
  assert.equal(prompts, 1); assert.deepEqual((await storage.readAccessGrant())?.domains, ['relay', 'theme']);
  const admission = await requestFirstOpenConsent(candidate, owner, storage, new AbortController().signal, owner.assertActive,
    async () => {prompts++; return true;});
  assert.deepEqual(admission.domains, ['outbox', 'relay', 'theme']); assert.equal(prompts, 2);
  const reopened = await requestFirstOpenConsent(candidate, owner, storage, new AbortController().signal, owner.assertActive,
    async () => {assert.fail('exact current approved grant should reopen');});
  assertVerifiedNappletAdmission(reopened, candidate);
});
test('an Outbox-only manifest does not acquire an undeclared relay grant', async t => {
  const {database} = await setup(t); const {owner, storage} = control(database);
  const candidate = await artifact(['outbox']);
  const admission = await requestFirstOpenConsent(candidate, owner, storage, new AbortController().signal, owner.assertActive,
    async request => {assert.deepEqual(request.domains, ['outbox']); return true;});
  assert.deepEqual(admission.domains, ['outbox']); assert.deepEqual((await storage.readAccessGrant())?.domains, ['outbox']);
});

test('an existing named pin reopens its saved data and grant under its original account and version', async t => {
  const {database, sqlite} = await setup(t);
  const modern = await artifact(['storage'], []);
  const id = '58274370-ec8f-4058-a4cc-b63e7e75ca4b';
  const historicalVersion = await sha(new TextEncoder().encode(modern.htmlHash + ' /index.html\n'));
  const pin = {id, title:'hello', source:'published' as const, publisher, appId:'hello', version:historicalVersion, eventId:modern.manifest.id};
  const owner = registration({user, publisher, appId:pin.appId, version:historicalVersion, instanceId:id});
  const signal = new AbortController().signal;
  await requestFirstOpenConsent(modern, owner, database.bindApp(owner).port, signal, owner.assertActive, async () => true);
  await database.bindStorage(owner).port.set('saved', 'prior release', 'instance');
  await database.close();
  const reopened = await openShellDatabase(sqlite, 'ios');
  try {
    const admission = await requestFirstOpenConsent(modern, owner, reopened.bindApp(owner).port, signal, owner.assertActive,
      async () => assert.fail('exact saved grant should reopen'));
    const input = JSON.parse(publishedHostInput(modern, admission, pin, {user,epoch:1,assertActive:owner.assertActive}, 'stage'));
    const registration = JSON.parse(input.configuration);
    assert.equal(input.htmlHash, modern.manifest.expectedHtmlHash);
    assert.equal(registration.version, historicalVersion);
    assert.equal(await reopened.bindStorage({...registration, assertActive:owner.assertActive}).port.get('saved', 'instance'), 'prior release');
  } finally { await reopened.close(); }
});

test('modern review separates optional access and binds only approved supported domains to the native host', async t => {
  const {database} = await setup(t); const {owner, storage} = control(database);
  const signal = new AbortController().signal;
  const legacy = await artifact(['theme']);
  await requestFirstOpenConsent(legacy, owner, storage, signal, owner.assertActive, async () => true);
  const modern = await artifact(['theme', 'unknown-required'], ['storage', 'unknown-optional']);
  assert.equal(modern.manifest.versionId, legacy.manifest.versionId);
  await assert.rejects(requestFirstOpenConsent(modern, owner, storage, signal, owner.assertActive, async request => {
    assert.deepEqual(request.domains, ['theme', 'unknown-required']);
    assert.deepEqual(request.optionalDomains, ['storage', 'unknown-optional']);
    assert.deepEqual(request.unsupportedDomains, ['unknown-required']);
    assert.deepEqual(request.unsupportedOptionalDomains, ['unknown-optional']);
    return false;
  }), FirstOpenConsentError);
  assert.deepEqual((await storage.readAccessGrant())?.domains, ['theme']);
  const admission = await requestFirstOpenConsent(modern, owner, storage, signal, owner.assertActive, async () => true);
  const descriptor = descriptorForPublishedArtifact(modern, '58274370-ec8f-4058-a4cc-b63e7e75ca4b');
  const wire = JSON.parse(publishedHostInput(modern, admission, descriptor, {user, epoch: 0, assertActive: owner.assertActive}, 'stage'));
  assert.equal(wire.manifestFormat, 'nip-5d');
  assert.equal(wire.htmlHash, modern.manifest.tags.find(tag => tag[0] === 'x')?.[1]);
  assert.equal(wire.version, descriptor.version);
  assert.notEqual(wire.version, wire.htmlHash);
  assert.deepEqual(JSON.parse(wire.configuration).domains, ['storage', 'theme']);
  assert.deepEqual((await storage.readAccessGrant())?.domains, ['storage', 'theme']);
  await requestFirstOpenConsent(modern, owner, storage, signal, owner.assertActive, async () => assert.fail('same grant must reopen'));

  const reclassified = await artifact(['storage', 'theme', 'unknown-required'], ['unknown-optional']);
  await assert.rejects(requestFirstOpenConsent(reclassified, owner, storage, signal, owner.assertActive, async request => {
    assert.deepEqual(request.domains, ['storage', 'theme', 'unknown-required']);
    return false;
  }), FirstOpenConsentError);
});

test('Intent requires explicit renewal while an unchanged non-Intent baseline grant still reopens', async t => {
  const {database} = await setup(t); const {owner, storage} = control(database);
  const signal = new AbortController().signal;
  const profile = 'hypergolic-native-2026-11-06-v1';
  const previousReview = (domains: string[]) => JSON.stringify({profile, requested: domains, domains});
  const game = await artifact(['theme'], []);
  await storage.replaceAccessGrant(['theme'], null, {}, previousReview(['theme']));
  await requestFirstOpenConsent(game, owner, storage, signal, owner.assertActive, async () => assert.fail('unchanged grant must reopen'));

  const baseline = (await storage.readAccessGrant())!;
  const handler = await artifact(['theme'], ['intent']);
  const intentReview = JSON.stringify([previousReview(['theme']), previousReview(['intent'])]);
  await storage.replaceAccessGrant(['intent', 'theme'], baseline.revision, {}, intentReview);
  const previous = await storage.readAccessGrant();
  await assert.rejects(requestFirstOpenConsent(handler, owner, storage, signal, owner.assertActive, async request => {
    assert.equal(request.eventId, handler.manifest.eventId);
    assert.deepEqual(request.optionalDomains, ['intent']);
    return false;
  }), FirstOpenConsentError);
  assert.deepEqual(await storage.readAccessGrant(), previous);
  await requestFirstOpenConsent(handler, owner, storage, signal, owner.assertActive, async () => true);
  assert.match((await storage.readAccessGrant())!.supportReview ?? '', /hypergolic-native-2026-11-06-intent-v1/);
  await requestFirstOpenConsent(handler, owner, storage, signal, owner.assertActive, async () => assert.fail('renewed Intent grant must reopen'));
});


for (const previouslyOffered of [false, true]) {
  test(`the file profile renews Media consent after ${previouslyOffered ? 'the 10 MiB profile' : 'unavailable Media'}`, async t => {
    const {database} = await setup(t);
    const {owner, storage} = control(database);
    const candidate = await artifact(['media', 'theme'], []);
    const baseline = 'hypergolic-native-2026-11-06-v1';
    const profile = previouslyOffered ? `${baseline}/hypergolic-native-2026-11-06-media-v1` : baseline;
    const domains = previouslyOffered ? ['media', 'theme'] : ['theme'];
    const older = JSON.stringify({profile, requested:['media','theme'], domains});
    await storage.replaceAccessGrant(domains, null, {}, older);
    const signal = new AbortController().signal;
    await assert.rejects(requestFirstOpenConsent(candidate, owner, storage, signal, owner.assertActive, async request => {
      assert.deepEqual(request.domains, ['media','theme']);
      assert.deepEqual(request.unsupportedDomains, []);
      return false;
    }), FirstOpenConsentError);
    assert.equal((await storage.readAccessGrant())?.supportReview, older);
    const accepted = await requestFirstOpenConsent(candidate, owner, storage, signal, owner.assertActive, async () => true);
    assert.deepEqual(accepted.domains, ['media','theme']);
    assert.match((await storage.readAccessGrant())!.supportReview ?? '', /media-file-v1/);
  });
}

test('previous profile reopens an exact saved pin with its old grant and fresh review enables Keys', async t => {
  for (const intent of [false, true]) await t.test(intent ? 'existing Intent profile' : 'existing base profile', async t => {
    const {database} = await setup(t); const {owner, storage} = control(database);
    const required = ['theme'];
    const optional = intent ? ['geo', 'intent', 'keys'] : ['geo', 'keys'];
    const previousOptional = intent ? ['intent'] : [];
    const previousDomains = [...previousOptional, 'theme'];
    const candidate = await artifact(required, optional);
    const oldReview = JSON.stringify([
      JSON.stringify({profile: 'hypergolic-native-2026-11-06-v1', requested: ['theme'], domains: ['theme']}),
      JSON.stringify({profile: intent ? 'hypergolic-native-2026-11-06-intent-v1' : 'hypergolic-native-2026-11-06-v1',
        requested: optional, domains: previousOptional}),
    ]);
    await storage.replaceAccessGrant(previousDomains, null, {}, oldReview);
    const signal = new AbortController().signal;
    const hostDomains = (admission: unknown) => {
      const descriptor = descriptorForPublishedArtifact(candidate, '58274370-ec8f-4058-a4cc-b63e7e75ca4b');
      const wire = JSON.parse(publishedHostInput(candidate, admission, descriptor,
        {user, epoch: 0, assertActive: owner.assertActive}, 'stage'));
      return JSON.parse(wire.configuration).domains;
    };
    const reopen = () => requestFirstOpenConsent(candidate, owner, storage, signal, owner.assertActive,
      async () => assert.fail('exact saved pin must keep its previous grant'), 'saved-pin');
    const oldAdmission = await reopen();
    assert.deepEqual(hostDomains(oldAdmission), previousDomains);
    assert.throws(() => hostDomains({...oldAdmission, domains: ['keys', 'theme']}));
    assert.throws(() => hostDomains({...oldAdmission, supportProfile: 'current'}));

    await assert.rejects(requestFirstOpenConsent(candidate, owner, storage, signal, owner.assertActive, async review => {
      assert.deepEqual(review.optionalDomains, optional);
      assert.deepEqual(review.unsupportedOptionalDomains, ['geo']);
      return false;
    }), FirstOpenConsentError);
    assert.equal((await storage.readAccessGrant())?.supportReview, oldReview);
    assert.deepEqual(hostDomains(await reopen()), previousDomains);

    const current = (await storage.readAccessGrant())!;
    await storage.replaceAccessGrant([...previousOptional, 'keys', 'theme'], current.revision, {}, oldReview);
    await assert.rejects(requestFirstOpenConsent(candidate, owner, storage, signal, owner.assertActive,
      async () => false, 'saved-pin'), FirstOpenConsentError);

    const approved = await requestFirstOpenConsent(candidate, owner, storage, signal, owner.assertActive, async () => true);
    assert.deepEqual(hostDomains(approved), [...previousOptional, 'keys', 'theme']);
  });
});

test('a remembered Outbox and Intent grant without Relay needs consent for independent Outbox authority', async t => {
  const {database} = await setup(t); const {owner, storage} = control(database);
  const signal = new AbortController().signal;
  const candidate = await artifact(['intent', 'outbox'], []);
  const domains = ['intent', 'outbox'];
  const prior = JSON.stringify({profile: 'hypergolic-native-2026-11-06-intent-v1', requested: domains, domains});
  await storage.replaceAccessGrant(domains, null, {}, prior);
  await assert.rejects(requestFirstOpenConsent(candidate, owner, storage, signal, owner.assertActive, async () => false),
    FirstOpenConsentError);
  assert.equal((await storage.readAccessGrant())?.supportReview, prior);
  const approved = await requestFirstOpenConsent(candidate, owner, storage, signal, owner.assertActive, async () => true);
  assert.deepEqual(approved.domains, domains);
  assert.match((await storage.readAccessGrant())!.supportReview ?? '', /hypergolic-native-2026-11-06-outbox-intent-v1/);
});


test('a saved Outbox and Relay pin keeps its historical grant until it is reopened for review', async t => {
  const {database} = await setup(t); const {owner, storage} = control(database);
  const required = ['outbox', 'theme'];
  const optional = ['intent', 'relay'];
  const candidate = await artifact(required, optional);
  const prior = JSON.stringify([
    JSON.stringify({profile: 'hypergolic-native-2026-11-06-v1', requested: required, domains: required}),
    JSON.stringify({profile: 'hypergolic-native-2026-11-06-intent-v1', requested: optional, domains: optional}),
  ]);
  const stored = await storage.replaceAccessGrant([...required, ...optional], null, {}, prior);
  const accepted = await requestFirstOpenConsent(candidate, owner, storage, new AbortController().signal,
    owner.assertActive, async () => assert.fail('the retained pin must reuse the exact old grant'), 'saved-pin');
  assert.deepEqual(accepted.domains, ['intent', 'outbox', 'relay', 'theme']);
  assert.deepEqual(await storage.readAccessGrant(), stored);
});

test('saved mixed pins keep effective legacy authority until a new review accepts the exact set', async t => {
  for (const relay of [false, true]) await t.test(relay ? 'previous Relay grant' : 'no previous Relay grant', async t => {
    const {database} = await setup(t); const {owner, storage} = control(database);
    const required = ['intent', 'keys', 'outbox', 'theme'];
    const optional = relay ? ['media', 'relay'] : ['media'];
    const candidate = await artifact(required, optional);
    const priorRequired = ['intent', 'outbox', 'theme'];
    const priorOptional = relay ? ['relay'] : [];
    const prior = JSON.stringify([
      JSON.stringify({profile: 'hypergolic-native-2026-11-06-intent-v1', requested: required, domains: priorRequired}),
      JSON.stringify({profile: 'hypergolic-native-2026-11-06-v1', requested: optional, domains: priorOptional}),
    ]);
    await storage.replaceAccessGrant([...priorRequired, ...priorOptional], null, {}, prior);
    const previous = await storage.readAccessGrant();
    const signal = new AbortController().signal;
    const descriptor = descriptorForPublishedArtifact(candidate, '58274370-ec8f-4058-a4cc-b63e7e75ca4b');
    const hostDomains = (admission: unknown) => JSON.parse(JSON.parse(publishedHostInput(candidate, admission,
      descriptor, {user, epoch: 0, assertActive: owner.assertActive}, 'stage')).configuration).domains;
    const reopen = () => requestFirstOpenConsent(candidate, owner, storage, signal, owner.assertActive,
      async () => assert.fail('saved pin must keep effective legacy authority'), 'saved-pin');
    const effective = relay ? ['intent', 'outbox', 'relay', 'theme'] : ['intent', 'theme'];
    assert.deepEqual(hostDomains(await reopen()), effective);
    await assert.rejects(requestFirstOpenConsent(candidate, owner, storage, signal, owner.assertActive, async review => {
      assert.deepEqual(review.domains, required);
      assert.deepEqual(review.optionalDomains, optional);
      assert.deepEqual(review.unsupportedDomains, []);
      assert.deepEqual(review.unsupportedOptionalDomains, []);
      return false;
    }), FirstOpenConsentError);
    assert.deepEqual(await storage.readAccessGrant(), previous);
    assert.deepEqual(hostDomains(await reopen()), effective);

    const accepted = await requestFirstOpenConsent(candidate, owner, storage, signal, owner.assertActive, async () => true);
    const granted = [...required, ...optional].sort();
    assert.deepEqual(hostDomains(accepted), granted);
    const current = (await storage.readAccessGrant())!;
    assert.deepEqual(current.domains, granted);
    assert.match(current.supportReview!, /outbox-keys-intent-v1/);
    assert.match(current.supportReview!, /media-file-v1/);
    assert.deepEqual(hostDomains(await reopen()), granted);
  });
});

test('Common social authority needs fresh review even with identical old domains split across required/optional',async t=>{
  for(const partition of [0,1,2])await t.test(String(partition),async t=>{
    const {database}=await setup(t),{owner,storage}=control(database);
    const required=partition===0?['common','identity','relay']:partition===1?['common']:['common','identity'];
    const optional=partition===0?[]:partition===1?['identity','outbox']:['relay'];
    const candidate=await artifact(required,optional),prior=publishedCapabilityCompatibility(required,optional,'before-social');
    await storage.replaceAccessGrant(prior.domains,null,{},prior.review);const old=await storage.readAccessGrant();
    const signal=new AbortController().signal,descriptor=descriptorForPublishedArtifact(candidate,'58274370-ec8f-4058-a4cc-b63e7e75ca4b');
    const config=(admission:unknown)=>JSON.parse(JSON.parse(publishedHostInput(candidate,admission,descriptor,{user,epoch:0,assertActive:owner.assertActive},'stage')).configuration);
    const saved=await requestFirstOpenConsent(candidate,owner,storage,signal,owner.assertActive,async()=>assert.fail('Saved read pin cannot broaden'),'saved-pin');assert.equal(config(saved).commonProfile,undefined);
    await assert.rejects(requestFirstOpenConsent(candidate,owner,storage,signal,owner.assertActive,async()=>false),FirstOpenConsentError);assert.deepEqual(await storage.readAccessGrant(),old);
    const approved=await requestFirstOpenConsent(candidate,owner,storage,signal,owner.assertActive,async()=>true);assert.equal(config(approved).commonProfile,'social-v1');assert.deepEqual(config(approved).domains,prior.domains);
    assert.notEqual((await storage.readAccessGrant())!.supportReview,prior.review);assert.equal(config(saved).commonProfile,undefined);
  });
});

test('CVM requires fresh effective review; saved finite/social pins retain their exact old authority',async t=>{
 for(const optionalCvm of [false,true])await t.test(optionalCvm?'optional CVM':'required CVM',async t=>{
  const {database}=await setup(t),{owner,storage}=control(database);
  const required=optionalCvm?['common','identity','outbox']:['common','cvm','identity','outbox'];
  const optional=optionalCvm?['cvm']:[];
  const candidate=await artifact(required,optional),previous=publishedCapabilityCompatibility(required,optional,'before-cvm');
  await storage.replaceAccessGrant(previous.domains,null,{},previous.review);const old=await storage.readAccessGrant();
  const descriptor=descriptorForPublishedArtifact(candidate,'58274370-ec8f-4058-a4cc-b63e7e75ca4b'),signal=new AbortController().signal;
  const config=(admission:unknown)=>JSON.parse(JSON.parse(publishedHostInput(candidate,admission,descriptor,{user,epoch:0,assertActive:owner.assertActive},'stage')).configuration);
  const saved=await requestFirstOpenConsent(candidate,owner,storage,signal,owner.assertActive,async()=>assert.fail('old pin must not gain service'),'saved-pin');
  assert.equal(config(saved).cvmProfile,undefined);assert.equal(config(saved).domains.includes('cvm'),false);assert.equal(config(saved).commonProfile,'social-v1');
  await assert.rejects(requestFirstOpenConsent(candidate,owner,storage,signal,owner.assertActive,async()=>false),FirstOpenConsentError);assert.deepEqual(await storage.readAccessGrant(),old);
  const renewed=await requestFirstOpenConsent(candidate,owner,storage,signal,owner.assertActive,async()=>true);
  assert.equal(config(renewed).cvmProfile,'directory-free-v2');assert.equal(config(renewed).commonProfile,'social-v1');assert.equal(config(renewed).domains.includes('cvm'),true);
  assert.equal(config(saved).cvmProfile,undefined);
 });
});

for (const optionalMedia of [false,true]) test(`live Media renews equal-domain ${optionalMedia?'optional':'required'} finite access`,async t=>{
  const {database}=await setup(t);const {owner,storage}=control(database);const signal=new AbortController().signal;
  const required=optionalMedia?['common','theme']:['common','media','theme'];const optional=optionalMedia?['media']:[];
  const candidate=await artifact(required,optional);const previous=publishedCapabilityCompatibility(required,optional,'before-live');
  await storage.replaceAccessGrant(previous.domains,null,{},previous.review);const old=await storage.readAccessGrant();
  const configuration=(admission:unknown)=>{
    const descriptor=descriptorForPublishedArtifact(candidate,'58274370-ec8f-4058-a4cc-b63e7e75ca4b');
    return JSON.parse(JSON.parse(publishedHostInput(candidate,admission,descriptor,{user,epoch:7,assertActive:owner.assertActive},'stage')).configuration);
  };
  const saved=await requestFirstOpenConsent(candidate,owner,storage,signal,owner.assertActive,async()=>assert.fail('saved pin must retain finite'),'saved-pin');
  assert.equal(saved.supportProfile,'before-live');assert.equal(configuration(saved).mediaProfile,undefined);assert.ok(saved.domains.includes('common'));
  let reviews=0;
  await assert.rejects(requestFirstOpenConsent(candidate,owner,storage,signal,owner.assertActive,async()=>{reviews++;return false;}),FirstOpenConsentError);
  assert.equal(reviews,1);assert.deepEqual(await storage.readAccessGrant(),old);
  const approved=await requestFirstOpenConsent(candidate,owner,storage,signal,owner.assertActive,async()=>{reviews++;return true;});
  assert.equal(reviews,2);assert.equal(approved.supportProfile,'current');assert.equal(configuration(approved).mediaProfile,'owners-background-audio-v1');
  assert.equal(configuration(saved).mediaProfile,undefined,'existing immutable admission never broadens');
});

test('no-Media review bytes remain exact and do not acquire a live discriminator',async t=>{
  const {database}=await setup(t);const {owner,storage}=control(database);const required=['common','theme'];const optional=['geo'];
  const before=publishedCapabilityCompatibility(required,optional,'before-live');
  assert.equal(publishedCapabilityCompatibility(required,optional).review,before.review);
  await storage.replaceAccessGrant(before.domains,null,{},before.review);
  const candidate=await artifact(required,optional);
  const admission=await requestFirstOpenConsent(candidate,owner,storage,new AbortController().signal,owner.assertActive,async()=>assert.fail('unchanged nonMedia grant'));
  assert.deepEqual(admission.domains,['common','theme']);
});

test('live renewal preserves the deployed Common and CVM authority independently',async t=>{
  const {database}=await setup(t),{owner,storage}=control(database),signal=new AbortController().signal;
  const required=['common','cvm','identity','media','outbox'],candidate=await artifact(required);
  const previous=publishedCapabilityCompatibility(required,[],'before-live');
  await storage.replaceAccessGrant(previous.domains,null,{},previous.review);const old=await storage.readAccessGrant();
  const descriptor=descriptorForPublishedArtifact(candidate,'58274370-ec8f-4058-a4cc-b63e7e75ca4b');
  const config=(admission:unknown)=>JSON.parse(JSON.parse(publishedHostInput(candidate,admission,descriptor,{user,epoch:7,assertActive:owner.assertActive},'stage')).configuration);
  const saved=await requestFirstOpenConsent(candidate,owner,storage,signal,owner.assertActive,async()=>assert.fail('saved CVM pin retains finite Media'),'saved-pin');
  assert.equal(config(saved).cvmProfile,'free-foreground-v1');assert.equal(config(saved).commonProfile,'social-v1');assert.equal(config(saved).mediaProfile,undefined);
  await assert.rejects(requestFirstOpenConsent(candidate,owner,storage,signal,owner.assertActive,async()=>false),FirstOpenConsentError);
  assert.deepEqual(await storage.readAccessGrant(),old);
  const approved=await requestFirstOpenConsent(candidate,owner,storage,signal,owner.assertActive,async()=>true);
  assert.equal(config(approved).cvmProfile,'directory-free-v2');assert.equal(config(approved).commonProfile,'social-v1');assert.equal(config(approved).mediaProfile,'owners-background-audio-v1');
  assert.equal(config(saved).mediaProfile,undefined);
});

test('a saved pre-Gamepad pin keeps its approved files and needs a new review for controller input', async t => {
  const {database} = await setup(t);
  const {owner, storage} = control(database);
  const required = ['fs'];
  const optional = ['gamepad'];
  const candidate = await artifact(required, optional);
  const previous = publishedCapabilityCompatibility(required, optional, 'before-gamepad');
  await storage.replaceAccessGrant(previous.domains, null, {}, previous.review);
  const signal = new AbortController().signal;
  const saved = await requestFirstOpenConsent(candidate, owner, storage, signal, owner.assertActive,
    async () => assert.fail('saved file grant should reopen'), 'saved-pin');
  assert.deepEqual(saved.domains, ['fs']);
  assert.equal(saved.supportProfile, 'before-gamepad');
  const renewed = await requestFirstOpenConsent(candidate, owner, storage, signal, owner.assertActive,
    async review => {
      assert.deepEqual(review.optionalDomains, ['gamepad']);
      assert.deepEqual(review.unsupportedOptionalDomains, []);
      return true;
    });
  assert.deepEqual(renewed.domains, ['fs', 'gamepad']);
});

test('v0.4 access reopens without new Catalog, System or Hashtree authority until reviewed', async t => {
  const {database} = await setup(t), {owner, storage} = control(database);
  const required = ['resource'], optional = ['catalog', 'system'];
  const candidate = await artifact(required, optional);
  const previous = publishedCapabilityCompatibility(required, optional, 'before-catalog');
  await storage.replaceAccessGrant(previous.grantedDomains, null, {}, previous.review);
  const signal = new AbortController().signal;
  const descriptor = descriptorForPublishedArtifact(candidate, '58274370-ec8f-4058-a4cc-b63e7e75ca4b');
  const configuration = (admission:unknown) => JSON.parse(JSON.parse(publishedHostInput(candidate, admission,
    descriptor, {user, epoch:7, assertActive:owner.assertActive}, 'stage')).configuration);
  const saved = await requestFirstOpenConsent(candidate, owner, storage, signal, owner.assertActive,
    async () => assert.fail('saved pin already has a reviewed grant'), 'saved-pin');
  assert.deepEqual(saved.domains, ['resource']);
  assert.equal(configuration(saved).resourceProfile, undefined);
  const reviewed = await requestFirstOpenConsent(candidate, owner, storage, signal, owner.assertActive, async () => true);
  assert.deepEqual(reviewed.domains, ['catalog', 'resource', 'system']);
  assert.equal(configuration(reviewed).resourceProfile, 'hashtree-read-v1');
});


test('a v0.5.0 Media approval keeps radio while napplet ownership requires renewal', async t => {
  const {database}=await setup(t), {owner,storage}=control(database), signal=new AbortController().signal;
  const required=['media','resource'], candidate=await artifact(required);
  const prior=publishedCapabilityCompatibility(required,[],'before-v060');
  await storage.replaceAccessGrant(prior.domains,null,{},prior.review);
  const descriptor=descriptorForPublishedArtifact(candidate,'58274370-ec8f-4058-a4cc-b63e7e75ca4b');
  const config=(admission:unknown)=>JSON.parse(JSON.parse(publishedHostInput(candidate,admission,descriptor,{user,epoch:7,assertActive:owner.assertActive},'stage')).configuration);
  const saved=await requestFirstOpenConsent(candidate,owner,storage,signal,owner.assertActive,async()=>assert.fail('saved pin must keep its review'),'saved-pin');
  assert.equal(config(saved).mediaProfile,'finite-live-mp3-v1');
  assert.equal(config(saved).resourceProfile,'hashtree-read-v1');
  const renewed=await requestFirstOpenConsent(candidate,owner,storage,signal,owner.assertActive,async()=>true);
  assert.equal(config(renewed).mediaProfile,'owners-background-audio-v1');
  assert.equal(config(saved).mediaProfile,'finite-live-mp3-v1');
});


test('background audio requires renewal of a foreground progressive Media approval', async t => {
  const {database}=await setup(t), {owner,storage}=control(database), signal=new AbortController().signal;
  const required=['media'], candidate=await artifact(required);
  const prior=publishedCapabilityCompatibility(required,[],'before-background');
  await storage.replaceAccessGrant(prior.domains,null,{},prior.review);
  const descriptor=descriptorForPublishedArtifact(candidate,'58274370-ec8f-4058-a4cc-b63e7e75ca4b');
  const config=(admission:unknown)=>JSON.parse(JSON.parse(publishedHostInput(candidate,admission,descriptor,{user,epoch:7,assertActive:owner.assertActive},'stage')).configuration);
  const saved=await requestFirstOpenConsent(candidate,owner,storage,signal,owner.assertActive,async()=>assert.fail('saved pin must keep foreground playback'),'saved-pin');
  assert.equal(config(saved).mediaProfile,'owners-progressive-audio-v1');
  const renewed=await requestFirstOpenConsent(candidate,owner,storage,signal,owner.assertActive,async()=>true);
  assert.equal(config(renewed).mediaProfile,'owners-background-audio-v1');
  assert.equal(config(saved).mediaProfile,'owners-progressive-audio-v1');
});

test('saved direct CVM keeps its grant until public directory access is reviewed', async t => {
  const {database} = await setup(t), {owner, storage} = control(database);
  const required = ['resource'], optional = ['cvm', 'media'];
  const candidate = await artifact(required, optional);
  const previous = publishedCapabilityCompatibility(required, optional, 'before-cvm-directory');
  assert.match(previous.review, /cvm-free-foreground-v1/);
  assert.match(publishedCapabilityCompatibility(required, optional).review, /cvm-directory-free-v2/);
  await storage.replaceAccessGrant(previous.grantedDomains, null, {}, previous.review);
  const unchanged = await storage.readAccessGrant();
  const signal = new AbortController().signal;
  const descriptor = descriptorForPublishedArtifact(candidate, '58274370-ec8f-4058-a4cc-b63e7e75ca4b');
  const config = (admission: unknown) => JSON.parse(JSON.parse(publishedHostInput(candidate, admission,
    descriptor, {user, epoch: 7, assertActive: owner.assertActive}, 'stage')).configuration);
  const saved = await requestFirstOpenConsent(candidate, owner, storage, signal, owner.assertActive,
    async () => assert.fail('saved direct grant must reopen'), 'saved-pin');
  assert.equal(saved.supportProfile, 'before-cvm-directory');
  assert.equal(config(saved).cvmProfile, 'free-foreground-v1');
  assert.equal(config(saved).resourceProfile, 'hashtree-read-v1');
  assert.equal(config(saved).mediaProfile, 'owners-background-audio-v1');
  await assert.rejects(requestFirstOpenConsent(candidate, owner, storage, signal, owner.assertActive, async () => false),
    FirstOpenConsentError);
  assert.deepEqual(await storage.readAccessGrant(), unchanged);
  const reviewed = await requestFirstOpenConsent(candidate, owner, storage, signal, owner.assertActive, async () => true);
  assert.equal(config(reviewed).cvmProfile, 'directory-free-v2');
  assert.deepEqual(reviewed.domains, saved.domains);
  assert.equal(config(saved).cvmProfile, 'free-foreground-v1');
});


test('a saved pre-expansion profile preserves optional grants until a fresh review accepts the expanded actions', async t => {
  const {database} = await setup(t); const {owner, storage} = control(database);
  const required = ['identity', 'relay'];
  const optional = ['cvm', 'fs', 'lists', 'media', 'outbox'];
  const candidate = await artifact(required, optional);
  const previous = publishedCapabilityCompatibility(required, optional, 'before-reviewed-data');
  const stored = await storage.replaceAccessGrant(previous.domains, null, {}, previous.review);
  const descriptor = descriptorForPublishedArtifact(candidate, '11ee48b0-a6ee-49d0-8f2d-ec80b7e5f047');
  const authority = {user, epoch:1, assertActive:owner.assertActive};
  const configuration = (admission: unknown) => JSON.parse(JSON.parse(publishedHostInput(candidate, admission, descriptor, authority, 'handle')).configuration);
  const signal = new AbortController().signal;
  const retained = await requestFirstOpenConsent(candidate, owner, storage, signal, owner.assertActive,
    async () => assert.fail('retained pins restore the exact old access'), 'saved-pin');
  assert.equal(retained.supportProfile, 'before-reviewed-data');
  assert.deepEqual(configuration(retained).domains, previous.domains);
  assert.equal(configuration(retained).dataAccessProfile, undefined);
  assert.equal(configuration(retained).mediaProfile, 'owners-background-audio-v1');
  assert.equal(configuration(retained).cvmProfile, 'directory-free-v2');
  assert.equal(configuration(retained).fsProfile, 'documents-tree-v1');
  assert.equal(hasReviewedDataFingerprint(stored.supportReview, 'outbox'), false);
  await assert.rejects(requestFirstOpenConsent(candidate, owner, storage, signal, owner.assertActive,
    async () => false, 'direct-open'), FirstOpenConsentError);
  assert.deepEqual(await storage.readAccessGrant(), stored);
  const renewed = await requestFirstOpenConsent(candidate, owner, storage, signal, owner.assertActive, async review => {
    assert.deepEqual(review.domains, required);
    assert.deepEqual(review.optionalDomains, optional);
    return true;
  }, 'direct-open');
  assert.equal(configuration(renewed).dataAccessProfile, 'reviewed-data-v1');
  const updated = await storage.readAccessGrant();
  assert.equal(updated?.revision, stored.revision + 1);
  assert.equal(hasReviewedDataFingerprint(updated?.supportReview, 'outbox'), true);
  for (const domain of ['identity', 'lists', 'relay'] as const) assert.equal(hasReviewedDataFingerprint(updated?.supportReview, domain), true);
  const resumed = await requestFirstOpenConsent(candidate, owner, storage, signal, owner.assertActive,
    async () => assert.fail('a reviewed current grant needs no repeated review'), 'saved-pin');
  assert.deepEqual(configuration(resumed), configuration(renewed));
});

test('a v0.7.0 Lists review does not silently grant public membership operations', async t => {
  const {database} = await setup(t);
  const {owner, storage} = control(database);
  const required = ['identity', 'lists', 'relay'];
  const candidate = await artifact(required, []);
  const current = publishedCapabilityCompatibility(required, []);
  const prior = current.review.replace('public-private-list-mutations-v2','public-private-list-mutations-v1');
  assert.notEqual(prior, current.review);
  const stored = await storage.replaceAccessGrant(current.domains, null, {}, prior);
  const signal = new AbortController().signal;
  await assert.rejects(requestFirstOpenConsent(candidate, owner, storage, signal, owner.assertActive,
    async () => false, 'saved-pin'), FirstOpenConsentError);
  assert.deepEqual(await storage.readAccessGrant(), stored);
  await requestFirstOpenConsent(candidate, owner, storage, signal, owner.assertActive, async () => true, 'direct-open');
  assert.equal((await storage.readAccessGrant())?.supportReview, current.review);
});
