import assert from 'node:assert/strict';
import test from 'node:test';
import {bindOfflineSaves, readOfflineSave} from '../../src/runtime/offline-saves.ts';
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
