import assert from 'node:assert/strict';
import {createDecipheriv, createHash} from 'node:crypto';
import test from 'node:test';
import {bech32, hex} from '@scure/base';
import {encode} from '@msgpack/msgpack';
import {createResourceService} from '../../src/resources/resource-service.ts';
import {checkManifestShape} from '../../src/resources/hashtree-bounds.ts';
import {createNativeResourceHttps} from '../../src/resources/native-resource-https.ts';
import {readHashtreeManifest} from '../../src/resources/hashtree-manifest.ts';
import {ResourceError} from '../../src/resources/resource-contract.ts';
import type {NativeRegistration} from '../../src/runtime/capability-protocol.ts';

const hash = (value: Uint8Array) => createHash('sha256').update(value).digest('hex');
const bytes = (hexadecimal: string) => Uint8Array.from(hex.decode(hexadecimal));
const registration: NativeRegistration = {sessionId:'test', generation:'host', epoch:1, user:'a'.repeat(64), publisher:'b'.repeat(64),
  version:'c'.repeat(64), appId:'tree-reader', instanceId:'reader', fixture:'published', domains:['resource'], resourceProfile:'hashtree-read-v1'};

function nhash(digest: string, key?: string) {
  const payload = bytes('0020' + digest + (key ? '0521' + key : ''));
  return 'htree://' + bech32.encode('nhash', bech32.toWords(payload), 256);
}
function environment() {
  const objects = new Map<string, Uint8Array<ArrayBuffer>>();
  const requests: string[] = [];
  const store = (data: Uint8Array) => {
    const digest = hash(data);
    objects.set(digest, Uint8Array.from(data));
    return digest;
  };
  const service = createResourceService({
    servers: () => ['https://blobs.public.org'], sha256: async data => hash(data),
    async https(url, _signal, active) {
      active();
      requests.push(url);
      assert.match(url, /^https:\/\/blobs\.public\.org\/[0-9a-f]{64}$/);
      const data = objects.get(url.slice(-64));
      if (!data) throw new ResourceError('not-found');
      return data;
    },
    async decryptHashtree(key, nonce, data) {
      const cipher = createDecipheriv('aes-256-gcm', key, nonce);
      cipher.setAuthTag(data.subarray(-16));
      return Uint8Array.from(Buffer.concat([cipher.update(data.subarray(0,-16)), cipher.final()]));
    },
  });
  return {objects, requests, store, bind(reg: NativeRegistration = registration) {
    const session = service.bind(reg, () => {});
    return (url: string, id = 'read') => session.execute({type:'resource.bytes', id, url},
      {nativeToken:'lease',assertActive() {}});
  }};
}
// Published fixed vectors in hashtree-spec 7781611, specs/chk-encryption.md.
const chk = {cipher: 'c65308d9c8649ff1c59820d0b3a030db34ad00f92d',
  key: '012cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824'};
const rnd = {cipher:'000102030405060708090a0b216d8e96be582844fc3a4e2a23eecfbe1a29cd5b6b',key:'02' + '02'.repeat(32)};
test('immutable reads authenticate each manifest and encrypted chunk and assemble files in order', async () => {
  const h = environment();
  const chunks = [chk, rnd].map(row => ({h:bytes(h.store(bytes(row.cipher))), k:bytes(row.key), s:5, t:0}));
  const file = h.store(encode({l:chunks, t:1}));
  const directory = h.store(encode({l:[{h:bytes(file),n:'a b.txt',s:10,t:1}],t:2}));
  const url = nhash(directory) + '/a%20b.txt';
  const result = await h.bind()(url);
  assert.equal(new TextDecoder().decode((result?.value as {bytes:Uint8Array}).bytes), 'hellohello');
  assert.deepEqual(h.requests.map(url => url.slice(-64)), [directory, file, ...chunks.map(c => hex.encode(c.h))]);
  h.objects.set(file, new Uint8Array(5));
  await assert.rejects(h.bind()(url), {code:'decode-failed'});
});
test('an older grant cannot fetch a Hashtree object, and invalid keys never yield plaintext', async () => {
  const h = environment();
  const digest = h.store(bytes(chk.cipher));
  const {resourceProfile: _old, ...old} = registration;
  await assert.rejects(h.bind(old)(nhash(digest,chk.key)), {code:'unsupported-scheme'});
  assert.deepEqual(h.requests, []);
  await assert.rejects(h.bind()(nhash(digest,'01'+'11'.repeat(32))), {code:'decode-failed'});
  await assert.rejects(h.bind()(nhash(digest,chk.key) + '/%2Fchild'), {code:'decode-failed'});
  assert.equal(h.requests.length, 1);
});

test('directory manifests retain canonical UTF-8 metadata order and reject reordered links', () => {
  const vector = bytes('82a16c9185a168c420ababababababababababababababababababababababababababababababababa16d84a231300aa13202a66e657374656484a2313001a13200a3ee8080a3626d70a4f0908080a661737472616ca676616c75657393cb3ff800000000000000cf0000000100000000a16ea178a17300a17400a17402');
  assert.equal(hash(vector), '029eaba56751e683172fe5f87875745fdb6eb3581cb9ea10eb1af6a518e630c9');
  assert.equal(readHashtreeManifest(vector, 2)[0]?.name, 'x');
  const h = new Uint8Array(32);
  assert.throws(() => readHashtreeManifest(encode({l:[{h,n:'z',s:0,t:0},{h,n:'a',s:0,t:0}],t:2}), 2), {code:'decode-failed'});
  assert.throws(() => readHashtreeManifest(encode({l:[{h,t:0,n:'a',s:0}],t:2}), 2), {code:'decode-failed'});
});

test('the manifest allocation budget accepts bounded values and rejects excess slots or depth', () => {
  checkManifestShape(encode(Array.from({length: 30}, () => Array(256).fill(0))));
  assert.throws(() => checkManifestShape(encode(Array.from({length: 32}, () => Array(256).fill(0)))), {code:'decode-failed'});
  let nested: unknown = 0;
  for (let i = 0; i < 16; i++) nested = [nested];
  assert.throws(() => checkManifestShape(encode(nested)), {code:'decode-failed'});
});

test('remaining item allowance is checked before a native body is copied', async () => {
  const id = '12345678-1234-4123-8123-123456789abc';
  let chunks = 0, cancelled = 0;
  const read = createNativeResourceHttps({
    newInstanceId: () => id, async fetchResourceHttps() { return '{"ok":true,"length":3}'; },
    readResourceHttpsChunk() { chunks++; return 'YWJj'; },
    cancelResourceHttps() { cancelled++; },
  });
  const signal = new AbortController().signal;
  await assert.rejects(read('https://public.example.org/file', signal, () => {}, id, 2), {code:'too-large'});
  assert.equal(chunks, 0);
  assert.equal(cancelled, 1);
  assert.equal(new TextDecoder().decode(await read('https://public.example.org/file', signal, () => {}, id, 3)), 'abc');
});
