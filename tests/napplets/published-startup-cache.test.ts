import assert from 'node:assert/strict';
import test from 'node:test';
import {createHash} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {naddrEncode} from 'nostr-tools/nip19';
import {finalizeEvent} from 'nostr-tools/pure';
import {createRuntimeOwner} from '../../src/runtime/runtime-owner.ts';
import type {PublishedSessionDependencies} from '../../src/napplets/published-session.ts';
import {releasePublishedArtifact} from '../../src/napplets/verified-artifact.ts';
import {emptyWorkspace,openNapplet,type NappletDescriptor} from '../../src/shell/workspace.ts';
import {setup} from '../storage/harness.ts';
import {NativeLeases} from '../runtime/native-leases.ts';

const fixture = new TextEncoder().encode('<!DOCTYPE html><html><head><title>Startup</title></head><body><!--' +
  '.'.repeat(512 * 1024) + '--><p>Ready</p></body></html>');
const hash = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex');
const file = hash(fixture);
const event = finalizeEvent({kind:35129,created_at:1_800_000_000,content:'',tags:[
  ['d','startup'],['path','/index.html',file],['x',hash(file + ' /index.html\n'),'aggregate'],
  ['server','https://blossom.example.org/'],['requires','theme'],
]},new Uint8Array(32).fill(6));
const address = naddrEncode({kind:35129,pubkey:event.pubkey,identifier:'startup'});
const user = '1'.repeat(64);
const noReview = async () => assert.fail('Expected exact saved grant');

test('verified startup stores the cold body once and avoids rewriting warmed Settings and exact link opens',async t=>{
  const {sqlite,database}=await setup(t);
  let workspace=emptyWorkspace(), queries=0, downloads=0, stages=0, reviews=0;
  const native=Object.assign(new NativeLeases(),{
    registerPublishedSession:()=>true,beginPublishedArtifact:()=> 'upload',
    appendPublishedArtifact:()=>true,finishPublishedArtifact:()=>{stages++;return 'a'.repeat(64);},
    cancelPublishedArtifact(){},revokePublishedSession(){},revokeAllPublishedArtifacts(){},
  });
  const identity={
    sessionAuthority:()=>({user,epoch:1,assertActive(){}}),
    getSnapshot:()=>({session:{epoch:1,workspace:{getSnapshot:()=>({workspace,error:null})}}}),
  } as unknown as PublishedSessionDependencies['identity'];
  const source={
    async query(){queries++;await delay(10);return [event];},
    async readHtml(){downloads++;await delay(25);return fixture;},
  };
  const owner=createRuntimeOwner(database,identity,native, {published: {
    sqlite,native,source,lookupRelays:()=>['wss://relay.example.org'],
  }});
  const signal=new AbortController().signal;
  const consent=async()=>{reviews++;return true;};
  async function open(label:string, select?:()=>Promise<NappletDescriptor>) {
    const start=performance.now(), oldCalls=sqlite.calls.length;
    const before=[queries,downloads,stages];
    const descriptor=select ? await select() : workspace.sessions[0]!;
    workspace=openNapplet(emptyWorkspace(),descriptor);
    const binding=await owner.openPublished(descriptor,signal,noReview);
    const stagedMs=performance.now()-start;
    assert.equal(binding.readyGeneration(),null);
    binding.ready('fixture-generation');
    assert.equal(binding.readyGeneration(),'fixture-generation');
    const readyMs=performance.now()-start;
    binding.revoke();
    const sql=sqlite.calls.slice(oldCalls).map(call=>call.sql);
    const writes=sql.filter(query=>query.startsWith('INSERT INTO verified_published_artifacts')).length;
    t.diagnostic(label+' '+JSON.stringify({fixtureBytes:fixture.length,stagedMs:+stagedMs.toFixed(2),
      readyCallbackMs:+readyMs.toFixed(2),sqlStatements:sql.length,artifactWrites:writes,
      manifestReads:queries-before[0]!,bodyReads:downloads-before[1]!,stages:stages-before[2]!}));
    return writes;
  }
  const cold=await open('Cold Settings',()=>owner.openPublishedLink(address,signal,consent));
  const settings=await open('Cached Settings',()=>owner.openPublishedLink(address,signal,consent));
  const exact=await open('Cached named link',async()=>{
    const active=()=>{};
    const candidate=await owner.resolveNappletLink(address,signal,active);
    try { return await owner.prepareNappletLink(candidate,signal,active,consent); }
    finally {releasePublishedArtifact(candidate);}
  });
  const pin = workspace.sessions[0]!;
  owner.diagnostics?.(pin,true);
  const pinned=await open('Saved pin');
  const timing=owner.diagnostics?.(pin)?.find(row=>row.title==='Saved napplet host ready');
  assert.match(timing?.detail ?? '', /Verification and staging .+ms · Review 0 ms · Host startup .+ms/);
  assert.deepEqual([cold,settings,exact,pinned],[1,0,0,0]);
  assert.deepEqual([queries,downloads,stages,reviews],[3,1,4,3]);
});
