import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash, randomUUID } from 'node:crypto';
import { finalizeEvent } from 'nostr-tools/pure';
import { verifyArtifact, verifyManifest, type VerifiedNappletArtifact } from '../../src/napplets/verified-artifact.ts';
import { descriptorForPublishedArtifact, publishedHostInput } from '../../src/napplets/published-host-input.ts';
import { requestFirstOpenConsent } from '../../src/napplets/first-open-consent.ts';
import { rootAppKey, snapshotAppKey } from '../../src/napplets/published-identity.ts';
import { decodeNativeRegistration, type NativeRegistration } from '../../src/runtime/capability-protocol.ts';
import { createCapabilityBroker } from '../../src/runtime/capability-broker.ts';
import { openShellDatabase } from '../../src/storage/database.ts';
import type { Scope } from '../../src/storage/ports.ts';
import { NativeLeases } from './native-leases.ts';
import { registration, setup } from '../storage/harness.ts';

const sha = (value:Uint8Array|string) => createHash('sha256').update(value).digest('hex');
const html = (text:string) => Buffer.from(`<!doctype html><html><head><title>Storage scope</title></head><body>${text}</body></html>`);
const primary = new Uint8Array(32).fill(11);
const peer = new Uint8Array(32).fill(12);
const user = '31'.repeat(32);

async function fixture(kind:15129|35129|5129, key:Uint8Array, created_at:number, bytes:Uint8Array, d = 'storage-scope') {
  const tags = [['x',sha(bytes)], ['R','storage']];
  if (kind===35129) tags.push(['d',d]);
  const event = finalizeEvent({kind, created_at, tags, content:'Offline published storage test'}, key);
  const coordinate = kind===5129 ? {kind, eventId:event.id} :
    kind===15129 ? {kind, pubkey:event.pubkey, identifier:'' as const, relayHints:[]} :
    {kind, pubkey:event.pubkey, identifier:d, relayHints:[]};
  return verifyArtifact(await verifyManifest(coordinate, JSON.parse(JSON.stringify(event))), bytes);
}

test('signed named, root and snapshot admissions isolate real broker and SQLite Storage', async t => {
  const { database, sqlite } = await setup(t,'android');
  const bytes=html('first artifact');
  const named=await fixture(35129,primary,1,bytes);
  const namedMetadata=await fixture(35129,primary,2,bytes);
  const namedOtherArtifact=await fixture(35129,primary,3,html('second artifact'));
  const namedPeer=await fixture(35129,peer,1,bytes);
  const namedOtherD=await fixture(35129,primary,1,bytes,'other-d');
  const root=await fixture(15129,primary,1,bytes);
  const rootMetadata=await fixture(15129,primary,2,bytes);
  const rootOtherArtifact=await fixture(15129,primary,3,html('second artifact'));
  const rootPeer=await fixture(15129,peer,1,bytes);
  const snapshot=await fixture(5129,primary,1,bytes);
  const snapshot2=await fixture(5129,primary,2,bytes);
  let db=database, requestId=0;
  const native=new NativeLeases();
  async function open(artifact:VerifiedNappletArtifact, existing?:NativeRegistration) {
    const desc=descriptorForPublishedArtifact(artifact,existing?.instanceId ?? randomUUID());
    const owner=registration({user,publisher:desc.publisher,appId:desc.appId,version:desc.version});
    const approval=await requestFirstOpenConsent(artifact,owner,db.bindApp(owner).port,new AbortController().signal,
      owner.assertActive,async () => {assert.ok(!existing, 'cold reopen retains the grant');return true;});
    const input=JSON.parse(publishedHostInput(artifact,approval,desc,{user,epoch:1,assertActive(){}},'a'.repeat(64)));
    assert.equal(input.htmlHash,artifact.htmlHash);
    const captured=decodeNativeRegistration({...JSON.parse(input.configuration),generation:randomUUID()});
    assert.equal(captured.version,sha(`${artifact.htmlHash} /index.html\n`));
    assert.deepEqual(captured.domains,['storage']);
    const broker=createCapabilityBroker(db,native,{registration:captured,assertActive(){}});
    const send=async (request:{type:string}&Record<string,unknown>)=>{
      const id='storage-audit-'+ ++requestId;
      const token=native.add(captured,{...request,id});
      await broker.dispatch(token);
      const result=native.results.get(token) as {id:string;type:string;value?:string|null;error?:string}|undefined;
      assert.ok(result);
      assert.equal(result?.id,id);
      assert.equal(result?.type,request.type+'.result');
      return result;
    };
    return {
      captured,
      get: async (scope?:Scope) => (await send({type:'storage.get',key:'one',...(scope ? {scope} : {})})).value,
      set: async (value:string, scope?:Scope) => {assert.equal((await send({type:'storage.set',key:'one',value,...(scope ? {scope} : {})})).error,undefined);},
      send,
      close: () => broker.revoke(),
    };
  }

  const n=await open(named), r=await open(root), s=await open(snapshot);
  await n.set('named'); await r.set('root'); await s.set('snapshot');
  assert.equal(r.captured.appId,rootAppKey(root.manifest.pubkey));
  assert.equal(s.captured.appId,snapshotAppKey(snapshot.manifest.eventId));
  for (const [endpoint,value] of [[n,'named'],[r,'root'],[s,'snapshot']] as const) assert.equal(await endpoint.get(),value);
  for (const artifact of [namedOtherArtifact,namedPeer,namedOtherD,rootOtherArtifact,rootPeer,snapshot2]) {
    const other=await open(artifact); assert.equal(await other.get(),null); other.close();
  }
  for (const [artifact,value] of [[namedMetadata,'named'],[rootMetadata,'root']] as const) {
    const current=await open(artifact); assert.equal(await current.get(),value); current.close();
  }
  for (const [field,value] of Object.entries({publisher:r.captured.publisher, kind:15129, d:'storage-scope', artifactHash:root.htmlHash,
    manifest:{kind:15129}, appId:r.captured.appId, version:r.captured.version, instanceId:r.captured.instanceId})) {
    const denied=await n.send({type:'storage.get',key:'one',[field]:value});
    assert.ok(!Object.hasOwn(denied,'value'));
    assert.ok(denied.error);
  }
  await n.set('named-instance','instance');
  const n2=await open(named);
  assert.equal(await n2.get('instance'),null);
  assert.equal(await n2.get(),'named');
  await n2.set('second instance','instance');
  assert.equal(await n.get('instance'),'named-instance');
  n2.close(); n.close(); r.close(); s.close();
  await database.close();
  db=await openShellDatabase(sqlite,'android');
  for (const [artifact,saved,shared,local] of [[named,n.captured,'named','named-instance'],
    [root,r.captured,'root',null],[snapshot,s.captured,'snapshot',null]] as const) {
    const endpoint=await open(artifact,saved);
    assert.equal(await endpoint.get(),shared);
    assert.equal(await endpoint.get('instance'),local);
    endpoint.close();
  }
  await db.close();
});
