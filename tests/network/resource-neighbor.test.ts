import assert from 'node:assert/strict';
import test from 'node:test';
import {createHash, randomUUID} from 'node:crypto';
import {parseResourceRequest, parseResourceURL} from '../../src/resources/resource-contract.ts';
import {createResourceService} from '../../src/resources/resource-service.ts';
import {createResourceBroker} from '../../src/resources/resource-broker.ts';
import {createResourceTransfers} from '../../src/resources/resource-transfers.ts';
import type {NativeRegistration} from '../../src/runtime/capability-protocol.ts';

const bytes = new TextEncoder().encode('nearby file');
const hash = createHash('sha256').update(bytes).digest('hex');
const address = 'neighborhood://' + '1'.repeat(64);
const url = 'blossom:' + hash + '.txt?xs=' + encodeURIComponent(address);
const registration: NativeRegistration = {sessionId:'session', generation:'gen', epoch:1, user:'a'.repeat(64),
  publisher:'b'.repeat(64), appId:'reader', version:'c'.repeat(64), instanceId:'instance', fixture:'published',
  domains:['resource', 'neighbor']};
const authority = {nativeToken:'token', assertActive() {}};
test('private xs is preserved before public discovery even with public hints, and malformed private xs fails closed', () => {
  assert.deepEqual(parseResourceURL(url + '&xs=files.example'), {scheme:'blossom',hash,neighborhoods:[address]});
  assert.throws(() => parseResourceURL('blossom:'+hash+'?xs=%6Eeighborhood%3A%2F%2F%bad'));
  assert.throws(() => parseResourceURL('blossom:'+hash+'?xs=neighborhood%3Ainvalid'));
});
test('a private read cannot use a public response cached under the same hash, and rechecks membership after staging', async () => {
  let publicCalls = 0, privateCalls = 0, member = true, corrupt = false;
  const host = {service:createResourceService({
    https:async () => { publicCalls++; return bytes; }, servers:() => ['https://files.example.com'],
    sha256:async value => createHash('sha256').update(value).digest('hex'),
    neighborhood:async (r, sources, digest) => {
      privateCalls++;
      assert.equal(r.user, registration.user);
      assert.deepEqual(sources, [address]); assert.equal(digest, hash);
      return {bytes:corrupt ? new Uint8Array([0]) : bytes, revalidate:async () => { if (!member) throw Error('revoked'); }};
    },
  }),transfers:createResourceTransfers(randomUUID)};
  const broker = createResourceBroker(host, {registration, assertActive() {}});
  const read = async (id: string, u: string) => JSON.parse((await broker.dispatch(parseResourceRequest({type:'resource.bytes',id,url:u}),authority))!);
  try {
    await read('public','blossom:' + hash);
    const {transfer} = await read('private',url);
    assert.equal(publicCalls,1); assert.equal(privateCalls,1);
    member = false;
    assert.deepEqual(JSON.parse((await broker.dispatch({type:'resource.__chunk',id:'c',handle:transfer.handle,offset:0},authority))!),{type:'resource.__chunk.result',id:'c',error:'revoked'});
    member = true; corrupt = true;
    assert.equal((await read('bad',url)).error,'decode-failed');
    const ungranted = host.service.bind({...registration,domains:['resource']}, () => {});
    await assert.rejects(ungranted.execute(parseResourceRequest({type:'resource.bytes',id:'foreign',url}),authority),/blocked-by-policy/);
    ungranted.revoke();
    assert.equal(publicCalls,1); assert.equal(privateCalls,2);
  } finally { broker.revoke(); host.service.revokeAll(); }
});

test('only a scoped, hash-verified update can return HTML as inert bytes up to the published artifact size',async()=>{
  const {MAX_HTML_BYTES}=await import('../../src/napplets/artifact-limits.ts');
  const head=new TextEncoder().encode('<!doctype html><html><head></head><body>'),tail=new TextEncoder().encode('</body></html>');
  const article=new Uint8Array(MAX_HTML_BYTES).fill(32);article.set(head);article.set(tail,article.length-tail.length);
  const digest=createHash('sha256').update(article).digest('hex'),url='blossom:sha256:'+digest+'?xs='+encodeURIComponent(address);
  let trusted=true,active=true,publicCalls=0;
  const host={service:createResourceService({https:async()=>{publicCalls++;return article;},servers:()=>['https://files.example.com'],
    sha256:async value=>createHash('sha256').update(value).digest('hex'),
    neighborhood:async()=>({bytes:article,updateFile:trusted,revalidate:async()=>{if(!active)throw Error('revoked');}})}),
    transfers:createResourceTransfers(randomUUID)};
  const broker=createResourceBroker(host,{registration,assertActive(){}});
  const read=async(id:string,url:string)=>JSON.parse((await broker.dispatch(parseResourceRequest({type:'resource.bytes',id,url}),authority))!);
  try {
    const {transfer}=await read('staged',url);
    assert.equal(transfer.length,MAX_HTML_BYTES);assert.equal(transfer.mime,'application/octet-stream');assert.equal(transfer.updateHash,digest);
    const first=await broker.dispatch({type:'resource.__chunk',id:'first',handle:transfer.handle,offset:0},authority);
    assert.equal(Buffer.from(JSON.parse(first!).base64,'base64').subarray(0,head.length).toString(),new TextDecoder().decode(head));
    active=false;assert.deepEqual(JSON.parse((await broker.dispatch({type:'resource.__chunk',id:'revoked',handle:transfer.handle,offset:256*1024},authority))!),{type:'resource.__chunk.result',id:'revoked',error:'revoked'});
    active=true;trusted=false;assert.equal((await read('unverified',url)).error,'too-large');assert.equal(publicCalls,0);
    assert.equal((await read('public','blossom:'+digest)).error,'too-large');assert.equal(publicCalls,1);
  }finally{broker.revoke();host.service.revokeAll();}
});

test('guest can read a peer’s scoped signed file with Get off, without leaking files to direct, foreign, or public destinations',async t=>{
  const {createNeighborReader}=await import('../../src/neighbor/resource-read.ts');
  const {createNeighborCatalog}=await import('../../src/neighbor/catalog.ts');
  const {openCatalogStorage}=await import('../../src/neighbor/catalog-storage.ts');
  const {DiskSQLite,registration:trusted}=await import('../storage/harness.ts');
  const {randomBytes}=await import('node:crypto'),disk=new DiskSQLite(),random=()=>randomBytes(32).toString('hex');
  const sha=(v:string|Uint8Array)=>createHash('sha256').update(v).digest('hex');
  const catalog=createNeighborCatalog(await openCatalogStorage(disk,'ios',random),async v=>sha(v),random,[],async b=>sha(b));
  t.after(async()=>{await catalog.close();disk.cleanup();});
  const owner=trusted(registration);
  await catalog.setLink(owner,'other','proximity','Partner',{session:'live'});
  const [near]=await catalog.list(owner),[phone]=await catalog.peers(owner,near.id);
  assert.ok(phone.address);
  let privateCalls=0,ordinary=0;const check=()=>{};
  const read=createNeighborReader({catalog:async()=>catalog,connected:(o,k,s)=>({owner:o,peerKey:k,session:s,ephemeral:false}),
    update:async(_c,peer,wire,id)=>{peer.owner.assertActive();assert.equal(wire,'nearby');assert.equal(id,hash);privateCalls++;return bytes;},
    blob:async()=>{ordinary++;throw Error('missing');}});
  assert.equal((await catalog.updates.choices(owner))[0].get,false);
  const found=await read(registration,[near.address],hash,check,check);
  assert.deepEqual(found.bytes,bytes);assert.ok(found.updateFile);assert.equal(privateCalls,1);assert.equal(ordinary,0);
  await assert.rejects(read({...registration,appId:'other'},[near.address],hash,check,check));assert.equal(privateCalls,1);
  await assert.rejects(read(registration,[phone.address],hash,check,check));assert.equal(privateCalls,1);assert.equal(ordinary,1);
  await catalog.setNearbyEnabled(owner,false);await assert.rejects(found.revalidate());
});

test('only a timely signature and matching native grant extend the original private Resource deadline', async () => {
  for (const scenario of ['verified', 'never-verified', 'wrong-xs', 'denied', 'expired', 'renew', 'revoked'] as const) {
    let now = 0, active = true, extensions = 0;
    const html = new TextEncoder().encode('<!doctype html><html><head></head><body></body></html>');
    const digest = createHash('sha256').update(html).digest('hex');
    const source = 'blossom:' + digest + '?xs=' + encodeURIComponent(address);
    const service = createResourceService({
      now: () => now, https: async () => { throw Error('public'); }, servers: () => [],
      sha256: async body => createHash('sha256').update(body).digest('hex'),
      extendUpdate(token, xs, hash) {
        assert.equal(token, authority.nativeToken);
        assert.equal(xs, address);
        assert.equal(hash, digest);
        extensions++;
        return scenario !== 'denied';
      },
      neighborhood: async (_r, _addresses, _hash, check, _registration, verified) => {
        now = scenario === 'expired' ? 16_000 : 12_000;
        if (scenario !== 'never-verified') verified(scenario === 'wrong-xs' ? 'neighborhood://' + '0'.repeat(64) : address);
        if (scenario === 'renew') { now = 290_000; verified(address); }
        if (scenario === 'revoked') active = false;
        now = scenario === 'renew' ? 300_001 : 200_000;
        check();
        return {bytes:html, updateFile:true, revalidate:async () => {}};
      },
    });
    const session = service.bind(registration, () => { if (!active) throw Error('inactive'); });
    try {
      const result = session.execute(parseResourceRequest({type:'resource.bytes',id:'download',url:source}), authority);
      if (scenario === 'verified') assert.ok((await result)?.value);
      else await assert.rejects(result, scenario === 'denied' || scenario === 'wrong-xs' ? /blocked-by-policy/ : scenario === 'revoked' ? /inactive/ : /timeout/);
      assert.equal(extensions, ['never-verified', 'expired', 'wrong-xs'].includes(scenario) ? 0 : scenario === 'renew' ? 2 : 1);
    } finally { session.revoke(); service.revokeAll(); }
  }
});

test('an authenticated private transfer cannot lend its extended deadline to public batch siblings', async () => {
  let now = 0, allowPublic!: () => void;
  const wait = new Promise<void>(resolve => { allowPublic = resolve; });
  const service = createResourceService({
    now: () => now, servers: () => [], extendUpdate: () => true,
    sha256: async value => createHash('sha256').update(value).digest('hex'),
    https: async () => { await wait; return bytes; },
    neighborhood: async (_r, _a, _h, check, _registration, verified) => {
      now = 12_000; verified(address); now = 45_000; check(); allowPublic();
      return {bytes, revalidate:async () => {}};
    },
  });
  const session = service.bind(registration, () => {});
  try {
    const result = await session.execute(parseResourceRequest({type:'resource.bytesMany',id:'batch',urls:['https://files.example.com/item',url]}), authority);
    const items = result?.items as {ok:boolean; error?:string}[];
    assert.equal(items[0].error,'timeout'); assert.equal(items[1].ok,true);
  } finally {session.revoke(); service.revokeAll();}
});
