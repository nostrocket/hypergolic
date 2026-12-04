import test from 'node:test';
import assert from 'node:assert/strict';
import {publicCatalog} from '../../src/routing/catalog-snapshot.ts';
import {catalogReply, createCatalogRead} from '../../src/routing/catalog-read.ts';
import {openRoutingCatalog} from '../../src/routing/routing-catalog.ts';
import {RequestHistory} from '../../src/runtime/request-history.ts';
import {CapabilityReadAdmission} from '../../src/runtime/capability-read-admission.ts';
import {DiskSQLite} from '../storage/harness.ts';
import {artifact, modernHandler, snapshotHandler} from './fixtures.ts';

test('projects signed named apps, including non-handlers, using this account’s verified catalog', async t => {
  const sqlite = new DiskSQLite(), routing = await openRoutingCatalog(sqlite, 'ios');
  t.after(async () => {await routing.close(); sqlite.cleanup();});
  const owner = {user:'01'.repeat(32), assertActive() {}};
  await routing.remember(owner, await artifact());
  await routing.remember(owner, await modernHandler([], ['theme']));
  await routing.remember(owner, await snapshotHandler());
  const cached = new Set(['notes', 'modern-handler']);
  const read = createCatalogRead(routing, async (_, handler) => cached.has(handler.appId), () => true);
  const snapshot = await read(owner, new AbortController().signal);
  assert.deepEqual(snapshot.napplets.map(row => row.identity.dTag).sort(), ['modern-handler','notes']);
  assert.deepEqual(snapshot.napplets.find(row => row.identity.dTag === 'modern-handler')?.archetypes, []);
  assert.deepEqual(snapshot.handlers[0]?.currentHandler, snapshot.napplets.find(row => row.identity.dTag === 'notes')?.identity);
  const other = await read({...owner, user:'02'.repeat(32)}, new AbortController().signal);
  assert.deepEqual(other, {napplets:[], handlers:[]});
  await routing.remember(owner, await artifact(10));
  const source = await routing.inspect(owner);
  assert.equal(publicCatalog(source, () => true).napplets.some(row => row.identity.dTag === 'notes'), false);
  assert.deepEqual(publicCatalog(source, () => false), {napplets:[], handlers:[]});
});

test('retains the Intent default, excludes a hidden target, and omits unverifiable parameter metadata', async t => {
  const sqlite = new DiskSQLite(), routing = await openRoutingCatalog(sqlite, 'android');
  t.after(async () => {await routing.close(); sqlite.cleanup();});
  const owner = {user:'01'.repeat(32), assertActive() {}};
  const modern = await modernHandler(), hidden = await snapshotHandler();
  await routing.remember(owner, modern); await routing.remember(owner, hidden);
  const source = await routing.inspect(owner);
  const visible = publicCatalog(source, () => true);
  assert.deepEqual(visible.napplets[0]?.archetypes[0]?.intents, [{intent:'open', convention:'napplet:napptest/open', parameters:[]}]);
  assert.deepEqual(visible.handlers, [{archetype:'napptest',currentHandler:null}]);
  await routing.prefer(owner, 'napptest', {publisher:modern.manifest.pubkey, appId:'modern-handler'});
  const selected = publicCatalog(await routing.inspect(owner), () => true);
  assert.deepEqual(selected.handlers[0]?.currentHandler, visible.napplets[0]?.identity);
});

test('rejects excess fields and duplicate IDs and revokes a pending Catalog read before returning data', async () => {
  const native = new CapabilityReadAdmission(), seen = new RequestHistory(8), user = '01'.repeat(32);
  const empty = async () => ({napplets:[], handlers:[]});
  const request = {type:'catalog.get',id:'one'};
  assert.equal(await catalogReply(request, false, user, seen, native, () => {}, empty), null);
  const invalid = await catalogReply({...request, user}, true, user, seen, native, () => {}, empty);
  assert.deepEqual(JSON.parse(invalid!), {type:'catalog.get.result',id:'one',error:'catalog unavailable'});
  assert.deepEqual(JSON.parse((await catalogReply(request, true, user, seen, native, () => {}, empty))!).snapshot, await empty());
  const duplicate = await catalogReply(request, true, user, seen, native, () => {}, empty);
  assert.ok(JSON.parse(duplicate!).error);
  let revoked = false;
  await assert.rejects(catalogReply({...request, id:'two'}, true, user, seen, native,
    () => {if (revoked) throw Error('revoked');}, async () => {revoked = true; return empty();}), /revoked/);
});
