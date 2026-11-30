import assert from 'node:assert/strict';
import test,{type TestContext} from 'node:test';
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {join} from 'node:path';
import {finalizeEvent} from 'nostr-tools/pure';
import {adoptNativePublishedBody,type NativePublishedBodyPort} from '../../src/napplets/native-published-body.ts';
import {releasePublishedArtifact,verifyArtifact,verifyManifest,verifyPublishedBody} from '../../src/napplets/verified-artifact.ts';
import {createNeighborCatalog} from '../../src/neighbor/catalog.ts';
import {NEIGHBOR_DATABASE,openCatalogStorage} from '../../src/neighbor/catalog-storage.ts';
import {readUpdateBody} from '../../src/neighbor/update-body.ts';
import {DiskSQLite,registration} from '../storage/harness.ts';

const hash=(bytes:Uint8Array|string)=>createHash('sha256').update(bytes).digest('hex');
const random=()=>randomBytes(32).toString('hex');
const png=new Uint8Array(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aNM0AAAAASUVORK5CYII=','base64'));
const html=new TextEncoder().encode('<!doctype html><html><head><title>App</title></head><body>content</body></html>');
const owner=registration(),other=registration({user:'b'.repeat(64)});
async function artifact(extra:string[][]=[],kind=35129,time=100){
  const input=JSON.parse(JSON.stringify(finalizeEvent({kind,created_at:time,content:'Version details',
    tags:[['d','desk'],['x',hash(html)],...extra]},new Uint8Array(32).fill(7))));
  const manifest=await verifyManifest({kind:35129,pubkey:input.pubkey,identifier:'desk',relayHints:[]},input);
  return {value:await verifyArtifact(manifest,html),event:input};
}
async function setup(t:TestContext,body?:ReturnType<typeof readUpdateBody>) {
  const disk=new DiskSQLite();t.after(()=>disk.cleanup());
  const open=async()=>createNeighborCatalog(await openCatalogStorage(disk,'ios',random),async text=>hash(text),random,[],async bytes=>hash(bytes),body);
  return {disk,open,c:await open()};
}

test('new rooms have independent update choices; complete signed packages survive restart only in opted-in scopes',async t=>{
  const {disk,open,c}=await setup(t),room=await c.create(owner,{name:'Garden'}),u=c.updates;
  const [near,garden]=await u.choices(owner);
  assert.ok(!near.share&&!near.get&&!garden.share&&!garden.get);
  const pkg=await artifact([['icon',hash(png),'image/png']]);
  await assert.rejects(u.save(owner,garden.channelKey,'share',pkg.value,png));
  await u.setChoice(owner,garden.channelKey,'share',true);
  await u.setChoice(owner,garden.channelKey,'get',true);
  await u.setChoice(owner,near.channelKey,'share',true);
  await u.save(owner,garden.channelKey,'share',pkg.value,png);
  await u.save(owner,garden.channelKey,'share',pkg.value,png);
  assert.deepEqual(await u.list(owner,garden.channelKey,'get'),[]);
  assert.equal(await u.file(owner,near.channelKey,hash(html),'share'),null);
  assert.equal(await u.file(other,garden.channelKey,hash(html),'share'),null);
  await u.save(owner,garden.channelKey,'get',pkg.value,png);
  const lease=await u.lease(owner,garden.channelKey,'share');
  const receiving=await u.lease(owner,garden.channelKey,'get');lease();
  await u.setChoice(owner,garden.channelKey,'share',false);
  await u.setChoice(owner,garden.channelKey,'share',true);
  assert.throws(lease);receiving();
  assert.deepEqual(await u.list(owner,garden.channelKey,'share'),[]);
  await c.close();assert.throws(receiving);
  const restarted=await open();
  assert.deepEqual(await restarted.updates.list(owner,garden.channelKey,'get'),[pkg.event]);
  assert.deepEqual(await restarted.updates.file(owner,garden.channelKey,hash(html),'get'),html);
  assert.deepEqual(await restarted.updates.file(owner,garden.channelKey,hash(png),'get'),png);
  disk.calls.length=0;
  assert.equal(await restarted.updates.hasFile(owner,garden.channelKey,hash(png),'get'),true);
  assert.equal(await restarted.updates.hasFile(owner,garden.channelKey,random(),'get'),false);
  assert.ok(!disk.calls.some(call=>call.sql.includes(' AS body')));
  const current=await restarted.updates.lease(owner,garden.channelKey,'get');
  await restarted.leave(owner,room.id);assert.throws(current);
  assert.equal(await restarted.updates.hasFile(owner,garden.channelKey,hash(html),'get'),false);
  const [before]=await restarted.updates.choices(owner);await restarted.setNearbyEnabled(owner,false);
  await restarted.setNearbyEnabled(owner,true);const [after]=await restarted.updates.choices(owner);
  assert.notEqual(before.channelKey,after.channelKey);assert.equal(after.share,false);
  await restarted.close();
});
test('lookalikes, missing, ambiguous and extra icons and changed HTML never expose a partial update; files recheck persisted bytes',async t=>{
  const {disk,c}=await setup(t),u=c.updates,[room]=await u.choices(owner);
  await u.setChoice(owner,room.channelKey,'share',true);
  const ordinary=await artifact(),icon=await artifact([['icon',hash(png),'image/png']]);
  const wrongMime=await artifact([['icon',hash(png),'image/jpeg']]),duplicate=await artifact([['icon',hash(png),'image/png'],['icon',hash(png),'image/png']]);
  for(const [candidate,bytes] of [[ordinary.value,png],[{...ordinary.value},undefined],[icon.value,undefined],
    [icon.value,new Uint8Array([0])],[wrongMime.value,png],[duplicate.value,png]] as const){
    await assert.rejects(u.save(owner,room.channelKey,'share',candidate,bytes));
  }
  assert.deepEqual(await u.list(owner,room.channelKey,'share'),[]);
  await u.save(owner,room.channelKey,'share',icon.value,png);
  const raw=disk.raw(NEIGHBOR_DATABASE);
  raw.prepare('UPDATE neighbor_updates SET icon=?').run(new Uint8Array([4,5]));
  await assert.rejects(u.file(owner,room.channelKey,hash(png),'share'));
  raw.prepare('UPDATE neighbor_updates SET html=?').run(new Uint8Array([1,2,3]));
  await assert.rejects(u.file(owner,room.channelKey,hash(html),'share'));
  const check=await u.lease(owner,room.channelKey,'share');
  await c.clearAccount(owner);assert.throws(check);
  assert.equal(raw.prepare('SELECT count(*) n FROM neighbor_updates').get()?.n,0);
  await c.close();
});
test('native-owned HTML is copied only from its retained, account-bound body database and verified again',async t=>{
  const disk=new DiskSQLite();t.after(()=>disk.cleanup());
  const path=join(disk.directory,'native-source.db'),source=disk.raw('native-source.db');
  source.exec('CREATE TABLE payload(id INTEGER PRIMARY KEY,body BLOB)');
  source.prepare('INSERT INTO payload VALUES(1,?)').run(html);
  const token=randomUUID();
  const port={publishedBodyDatabase:async(value:string,account:string,length:number)=>{
    assert.equal(value,token);assert.equal(account,owner.user);assert.equal(length,html.length);return path;
  },releasePublishedBody(){},createPublishedBodyToken:()=>assert.fail(),verifyCachedPublishedBody:()=>assert.fail(),stagePublishedBody:()=>assert.fail()} satisfies NativePublishedBodyPort;
  const body=adoptNativePublishedBody(port,token,hash(html),html.length);
  const pkg=await artifact(),native=await verifyPublishedBody(pkg.value.manifest,body);
  const c=createNeighborCatalog(await openCatalogStorage(disk,'ios',random),async text=>hash(text),random,[],async bytes=>hash(bytes),readUpdateBody(disk,()=>port));
  const [room]=await c.updates.choices(owner);
  await c.updates.setChoice(owner,room.channelKey,'share',true);
  await c.updates.save(owner,room.channelKey,'share',native);
  assert.deepEqual(await c.updates.file(owner,room.channelKey,hash(html),'share'),html);
  source.prepare('UPDATE payload SET body=?').run(new Uint8Array(html.length).fill(66));
  await assert.rejects(c.updates.save(owner,room.channelKey,'share',native));
  releasePublishedArtifact(native);await c.close();
});

test('a version-three database retains pre-extension neighborhoods with both choices off',async t=>{
  const {disk,c,open}=await setup(t);
  const room=await c.create(owner,{name:'Established'});await c.close();
  const raw=disk.raw(NEIGHBOR_DATABASE);
  raw.exec('DROP TABLE neighbor_updates; PRAGMA user_version=3');
  const restarted=await open();
  const [nearby,named]=await restarted.updates.choices(owner);
  assert.equal(named.name,'Established');assert.ok(!nearby.get && !nearby.share && !named.get && !named.share);
  assert.equal((await restarted.list(owner))[1].id,room.id);
  await restarted.close();
});
