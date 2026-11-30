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
    assert.equal(await broker.dispatch({type:'resource.__chunk',id:'c',handle:transfer.handle,offset:0},authority),null);
    member = true; corrupt = true;
    assert.equal((await read('bad',url)).error,'decode-failed');
    const ungranted = host.service.bind({...registration,domains:['resource']}, () => {});
    await assert.rejects(ungranted.execute(parseResourceRequest({type:'resource.bytes',id:'foreign',url}),authority),/blocked-by-policy/);
    ungranted.revoke();
    assert.equal(publicCalls,1); assert.equal(privateCalls,2);
  } finally { broker.revoke(); host.service.revokeAll(); }
});
