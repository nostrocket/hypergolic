import assert from 'node:assert/strict';
import test from 'node:test';
import {bindOfflineSaves, readOfflineSave, watchOfflineSave, type OfflineSave} from '../../src/runtime/offline-saves.ts';
import {registration, setup} from '../storage/harness.ts';

test('offline save controls fence durable grant mutations and release on close', async t => {
  const {database, sqlite} = await setup(t);
  const trusted = registration();
  const calls: unknown[] = [];
  const active = {id:'job-1', state:'downloading', index:0, total:1, progress:43};
  const port = {
    setOfflineSaveControlAvailable: (value: boolean) => { calls.push(value); },
    setOfflineSaveGrantChanging: (...args: [string,string,string,boolean]) => { calls.push(args); },
    offlineSaveStatus: async () => ({...active, title:'must stay native'}),
    cancelOfflineSave: (id: string) => { calls.push(id); },
  };
  assert.equal(bindOfflineSaves({},port),null);
  const owner = bindOfflineSaves(database,port);
  assert.ok(owner);
  const fence = (applying: boolean) => [trusted.user,trusted.publisher,trusted.appId,applying];
  assert.deepEqual(calls,[true]);
  const app = database.bindApp(trusted).port;
  const granted = await app.replaceAccessGrant(['storage'], null);
  sqlite.onStep = sql => {
    if (sql.startsWith('DELETE FROM access_grants')) assert.deepEqual(calls.at(-1),fence(true));
  };
  await app.revokeAccessGrant(granted.revision);
  assert.deepEqual(calls.slice(1),[fence(true),fence(false),fence(true),fence(false)]);
  assert.deepEqual(await owner.status(),active);
  await owner.cancel(active.id);
  const beforeClose = owner.status();
  owner.close();
  assert.equal(await beforeClose,null);
  await owner.cancel(active.id);
  assert.deepEqual(calls.slice(-2),[active.id,false]);
});

test('offline status rejects invalid bounds and excludes title and URL', () => {
  const valid = {id:'opaque',state:'waiting',index:1,total:2,progress:0};
  assert.deepEqual(readOfflineSave({...valid,url:'https://episode.example.org'}),valid);
  for (const patch of [{id:'bad id'}, {total:5}, {total:1}, {state:'complete'}, {progress:-1}, {progress:2.1}]) {
    assert.equal(readOfflineSave({...valid,...patch}),null);
  }
});

const saving: OfflineSave = {id:'job',state:'downloading',index:0,total:1,progress:40};

test('Home reads once when idle, tracks waiting and downloading on return, then stops after cancellation', async t => {
  t.mock.timers.enable({apis:['setTimeout']});
  const shown: (OfflineSave | null)[] = [];
  let current: OfflineSave | null = null, reads = 0;
  const service = {
    async status() { reads++; return current; },
    cancel(id: string) { if (current?.id === id) current = null; },
  };
  const show = (job: OfflineSave | null) => shown.push(job);
  const stop = watchOfflineSave(service, show);
  await Promise.resolve();
  t.mock.timers.tick(60_000);
  assert.equal(reads, 1);
  stop();
  const waiting: OfflineSave = {...saving, state:'waiting', progress:0};
  current = waiting;
  const leave = watchOfflineSave(service, show);
  await Promise.resolve();
  current = saving;
  t.mock.timers.tick(1000);
  await Promise.resolve();
  service.cancel(shown.at(-1)!.id);
  t.mock.timers.tick(1000);
  await Promise.resolve();
  t.mock.timers.tick(60_000);
  assert.deepEqual(shown, [null, waiting, saving, null]);
  assert.equal(reads, 4);
  leave();
});

test('a suspended Home drops late status without scheduling overlapping or stale reads', async t => {
  t.mock.timers.enable({apis:['setTimeout']});
  const pending = Promise.withResolvers<OfflineSave | null>();
  const shown: (OfflineSave | null)[] = [];
  let reads = 0;
  const stop = watchOfflineSave({status() { reads++; return pending.promise; }}, job => shown.push(job));
  t.mock.timers.tick(5000);
  stop();
  const resumed = watchOfflineSave({status:async () => null}, job => shown.push(job));
  pending.resolve(saving);
  await Promise.resolve();
  t.mock.timers.tick(5000);
  assert.equal(reads, 1);
  assert.deepEqual(shown, [null]);
  resumed();
});

test('temporary status failures preserve cancellation, back off, and recover until Home closes', async t => {
  t.mock.timers.enable({apis:['setTimeout']});
  const shown: (OfflineSave | null)[] = [];
  let reads = 0;
  const stop = watchOfflineSave({async status() {
    reads++;
    if (reads === 2 || reads === 3) throw Error('status unavailable');
    return saving;
  }}, job => shown.push(job));
  await Promise.resolve();
  for (const delay of [1000, 1000, 1999]) {
    t.mock.timers.tick(delay);
    await Promise.resolve();
  }
  assert.equal(reads, 3);
  assert.deepEqual(shown, [saving]);
  t.mock.timers.tick(1);
  await Promise.resolve();
  assert.deepEqual(shown, [saving, saving]);
  stop();
  t.mock.timers.tick(5000);
  assert.equal(reads, 4);
});
