import assert from 'node:assert/strict';
import test from 'node:test';
import {createNappletDiagnostics, redactedSummary} from '../../src/runtime/napplet-diagnostics.ts';
import {createSessionDiagnostics} from '../../src/runtime/session-diagnostics.ts';
import {parseRelaySubscribe} from '../../src/network/relay-subscription-contract.ts';

test('neighborhood queue pressure is distinct from a rejected read', () => {
  const trace = createNappletDiagnostics();
  trace.neighborBusy();
  trace.requestFailed('neighbor.list', false, 'denied');
  const [, busy, denial] = trace.snapshot();
  assert.equal(busy?.title, 'Neighborhood request queue busy');
  assert.doesNotMatch(busy!.detail, /denied/);
  assert.equal(denial?.detail, 'neighbor.list · denied');
  assert.match(redactedSummary(trace.snapshot()), /Neighborhood request queue busy/);
});

const raw = {type:'relay.subscribe', id:'private-id', subId:'private-sub', relay:'wss://relay.example.org/private-path',
  filters:[{kinds:[31237],limit:500,authors:['a'.repeat(64)]}]};
test('relay observations distinguish refusal, empty history and timeout without exporting destinations or filters', () => {
  const trace = createNappletDiagnostics();
  const request = parseRelaySubscribe(raw);
  trace.relay(request, raw).rejected(true);
  trace.relay(request).observe({type:'relay.eose',subId:raw.subId});
  trace.relay(request).observe({type:'relay.closed',subId:raw.subId,reason:'relay timeout'});
  const rows = trace.snapshot();
  assert.equal(rows[1]?.hostname,'relay.example.org');
  assert.equal(rows[1]?.networkSettings,true);
  const summary = redactedSummary(rows);
  for (const expected of ['Relay destination denied','Stored events complete','0 events observed','Relay timed out','Requested limit 500','Host filter limit 32']) assert.ok(summary.includes(expected));
  for (const excluded of ['relay.example.org','private-',raw.filters[0]!.authors[0]!]) assert.ok(!summary.includes(excluded));
});
test('snapshots freeze pending work, keep separate bindings independent and evict old entries', () => {
  let now = 100;
  const trace = createNappletDiagnostics(() => now);
  const finish = trace.resource();
  const pending = trace.snapshot();
  now += 250;
  finish(false);
  assert.equal(pending[1]?.title,'Resource request pending');
  assert.equal(trace.snapshot()[1]?.detail,'Elapsed 250 ms.');
  const other = createNappletDiagnostics();
  for (let i = 0; i < 100; i++) trace.resource();
  assert.equal(trace.snapshot().length,64);
  assert.equal(other.snapshot().length,1);
});

test('failure summaries admit only canonical reasons for their own public operation', () => {
  const trace = createNappletDiagnostics(() => 0);
  trace.requestFailed('fs.pickFile', false, '/Documents/private-title');
  trace.requestFailed('fs.read', false, 'catalog unavailable');
  trace.requestFailed('neighbor.private-operation', false, 'denied');
  trace.resource()(false, 'timeout', 'decode-failed', 'timeout', 'private-host/detail');
  assert.deepEqual(trace.snapshot().slice(1).map(row => row.detail), [
    'fs.pickFile', 'fs.read', 'neighbor · denied', 'Elapsed 0 ms.\ntimeout\ndecode-failed',
  ]);
});

test('recording is opt-in and stays within one exact publication and account generation', () => {
  const registry = createSessionDiagnostics();
  const session = {source: 'published' as const, id: 'demo', eventId: '1'.repeat(64), version: '2'.repeat(64),
    publisher: '3'.repeat(64), appId: 'demo', title: 'Demo'};
  const account = {user: '4'.repeat(64), epoch: 1};
  assert.equal(registry.trace(session, account), undefined);
  const trace = registry.start(session, account);
  trace.verified(['fs', 'relay'], ['unknown-private-value'], ['fs']);
  trace.requestFailed('fs.private-value', true);
  trace.requestFailed('identity.getBlocked', true);
  trace.hostError('artifact-integrity');
  trace.hostError('private-value');
  const summary = redactedSummary(trace.snapshot(), session);
  for (const expected of [session.eventId, session.version, 'Required: fs, relay', 'Granted: fs', 'Unavailable: relay, 1 unrecognized', 'identity.getBlocked', 'Host failed', 'artifact-integrity']) {
    assert.ok(summary.includes(expected));
  }
  for (const excluded of ['private-value', account.user, session.publisher]) assert.ok(!summary.includes(excluded));
  assert.equal(registry.trace({...session, version: '5'.repeat(64)}, account), undefined);
  assert.equal(registry.trace(session, {...account, epoch: 2}), undefined);
  assert.equal(registry.trace(session, {...account, user: '6'.repeat(64)}), undefined);
  registry.forget(session.id);
  assert.equal(registry.trace(session, account), undefined);
  const fresh = registry.start(session, account);
  trace.hostError();
  assert.equal(fresh.snapshot().length, 1);
  registry.clear();
  assert.equal(registry.trace(session, account), undefined);
});

test('saved launch timing measures host readiness separately from consent and final staging', () => {
  let now=0;
  const trace=createNappletDiagnostics(()=>now), attempt=trace.pinnedStartup();
  now=18; attempt.stage('Review');
  now=1018; attempt.stage('Verification and staging');
  now=1045; attempt.stage('Host startup');
  now=1061; attempt.finish('ready');
  now=2050; attempt.finish('closed');
  const [row]=trace.snapshot().slice(1);
  assert.equal(row?.title,'Saved napplet host ready');
  assert.equal(row?.detail,'Verification and staging 45 ms · Review 1000 ms · Host startup 16 ms');
});

test('only attributed native exits identify a renderer crash in local diagnostics', () => {
  const trace = createNappletDiagnostics();
  trace.hostError('renderer-crashed');
  trace.hostError('renderer-stopped', 'crashed');
  trace.hostError('renderer-stopped', 'terminated');
  const entries = trace.snapshot().slice(1);
  assert.deepEqual(entries.map(entry => entry.title), ['Host failed', 'Renderer stopped', 'Renderer stopped']);
  assert.match(entries[1]!.detail, /crash/);
  assert.match(entries[2]!.detail, /process ended/);
});
