import test, {type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {naddrEncode} from 'nostr-tools/nip19';
import {createRelayReadQueue} from '../../src/network/relay-read-queue.ts';
import {createRelayHealth} from '../../src/network/relay-health.ts';
import {createInteractiveLookup, type LookupMetrics} from '../../src/napplets/interactive-lookup.ts';
import {createNativePublishedRelayLookup, type NativePublishedRelayPort} from '../../src/napplets/native-published-relay.ts';
import {EMBEDDED_TEST_COORDINATE, EMBEDDED_TEST_EVENT} from '../../src/napplets/embedded-test-fixture.ts';

const link = naddrEncode(EMBEDDED_TEST_COORDINATE);
const relays = ['wss://carrier.example.org'];
const tick = () => new Promise<void>(resolve => setImmediate(resolve));
function clock(t: TestContext) {
  let now = 0;
  t.mock.timers.enable({apis:['setTimeout']});
  t.mock.method(performance,'now',() => now);
  return async (ms: number) => { now += ms; t.mock.timers.tick(ms); await tick(); };
}
type Response = 'ok'|'invalid'|'hang'|'refused'|'network'|'empty';
function scenario(...responses: Response[]) {
  const queue = createRelayReadQueue();
  const controller = new AbortController();
  const waits: boolean[] = [];
  const reports: LookupMetrics[] = [];
  const pending = new Map<string,(frames:string[])=>void>();
  const calls: string[] = [];
  let cancelled = 0, revoked = false;
  const port: NativePublishedRelayPort = {
    newInstanceId:randomUUID,
    async queryPublishedRelay(id,url,_text,sub) {
      calls.push(url);
      const response = responses.shift();
      if (response === 'hang') return new Promise(resolve => pending.set(id,resolve));
      if (response === 'network') throw Object.assign(new Error('offline'), {code:'ERR_RELAY_TRANSPORT'});
      if (response === 'refused') throw new Error('denied');
      const event = response === 'invalid' ? {...EMBEDDED_TEST_EVENT,sig:'0'.repeat(128)} : EMBEDDED_TEST_EVENT;
      return [...(response === 'empty' ? [] : [JSON.stringify(['EVENT',sub,event])]), JSON.stringify(['EOSE',sub])];
    },
    async queryPublishedRelayMeasured(...args) {
      const frames = await port.queryPublishedRelay(...args);
      return {frames,connectedMs:12, firstEventMs:15, eoseMs:17};
    },
    cancelPublishedRelay(id) { if (pending.delete(id)) cancelled++; },
    revokeAllPublishedRelay() {},
  };
  const source = {...createNativePublishedRelayLookup(port,undefined,{queue,priority:'open'}),
    async readHtml(): Promise<never> { throw new Error('unexpected download'); }};
  const read = createInteractiveLookup(value=>waits.push(value),value=>reports.push(value),queue);
  const run = (pinnedEventId?: string) => read(link,{source,signal:controller.signal,lookupRelays:relays,pinnedEventId,
    assertActive() { if (revoked) throw new Error('inactive'); }});
  return {run,queue,controller,waits,reports,calls,cancelled:()=>cancelled,revoke:()=>{revoked=true;}};
}

test('thirty stable and thirty interrupted signed lookups reach the same manifest once',async t=>{
  const advance = clock(t);
  for (let i=0;i<30;i++) {
    const stable = scenario('ok');
    assert.equal((await stable.run()).id,EMBEDDED_TEST_EVENT.id);
    assert.equal(stable.calls.length,1);
    const s = scenario('hang','ok');
    const read = s.run();
    s.queue.networkChanged();
    s.queue.setForeground(false);
    await advance(10_000);
    assert.deepEqual(s.waits,[true]);
    s.queue.setForeground(true);
    await advance(349);
    assert.equal(s.calls.length,1);
    await advance(1);
    assert.equal((await read).id,EMBEDDED_TEST_EVENT.id);
    assert.equal(s.cancelled(),1);
    assert.deepEqual(s.waits,[true,false]);
    assert.deepEqual(s.reports,[{elapsedMs:10350,queueMs:0,attempts:2,peers:2,retries:1,
      connectedMs:10362,firstEventMs:10365,eoseMs:10367,firstResultMs:10350,pathChanges:1}]);
  }
});

test('an offline start waits for a stable path without spending the retry or admitting stale routes',async t=>{
  const advance=clock(t);
  const s=scenario('ok');
  s.queue.setForeground(false);
  const read=s.run();
  for (let i=0;i<50;i++) {
    s.queue.setForeground(true);
    await advance(200);
    s.queue.setForeground(false);
  }
  assert.equal(s.calls.length,0);
  s.queue.setForeground(true);
  await advance(350);
  await read;
  assert.equal(s.reports[0]?.retries,0);
});

test('only a typed transient transport failure retries and the two pre-review manifests share that retry',async t=>{
  const advance=clock(t);
  const s=scenario('network','ok','network','ok');
  const pinned=s.run(EMBEDDED_TEST_EVENT.id);
  await tick();
  await advance(350);
  await pinned;
  await assert.rejects(s.run(),{code:'PUBLISHED_LOOKUP_UNAVAILABLE'});
  assert.equal(s.calls.length,3);
  for (const result of ['invalid','refused','empty'] as const) {
    const denied=scenario(result,'ok');
    await assert.rejects(denied.run());
    assert.equal(denied.calls.length,1);
    assert.deepEqual(denied.waits,[]);
  }
});

test('expiry, cancellation, settings changes and loss of ownership prevent automatic resumption',async t=>{
  const advance=clock(t);
  for (const reason of ['cancel','settings','account','expiry']) {
    const s=scenario('ok');
    s.queue.setForeground(false);
    const rejected=assert.rejects(s.run());
    if (reason==='cancel') s.controller.abort();
    if (reason==='settings') s.queue.invalidate();
    if (reason==='account') s.revoke();
    if (reason==='expiry') await advance(30_000);
    s.queue.setForeground(true);
    await advance(350);
    await rejected;
    assert.equal(s.calls.length,0);
    assert.deepEqual(s.waits,[true,false]);
  }
});

test('a second silent peer cannot renew the active deadline after a switch',async t=>{
  const advance=clock(t);
  const s=scenario('hang','hang');
  const rejected=assert.rejects(s.run());
  await advance(8000);
  s.queue.setForeground(false);
  await tick();
  s.queue.setForeground(true);
  await advance(350);
  await advance(2000);
  await rejected;
  assert.equal(s.calls.length,2);
  assert.equal(s.cancelled(),2);
});

test('relay health only reorders the authorised set, cools down failures, and forgets the old path',()=>{
  let now=0;
  const health=createRelayHealth(()=>now);
  const peers=['a','b','c','d'];
  health.note('a',2,'failed');
  health.note('b',1,'empty');
  health.note('c',3500,'useful');
  health.note('removed',1,'useful');
  assert.deepEqual(health.order(peers),['c','d','b','a']);
  now=3000;
  assert.deepEqual(health.order(peers),['c','a','d','b']);
  now=61000;
  assert.deepEqual(health.order(peers),peers);
  health.note('d',1,'useful');
  health.reset();
  assert.deepEqual(health.order(peers),peers);
});
