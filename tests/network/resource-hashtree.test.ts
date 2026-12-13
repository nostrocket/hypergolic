import assert from 'node:assert/strict';
import {createCipheriv, createDecipheriv, createHash, hkdfSync} from 'node:crypto';
import {finalizeEvent, getPublicKey, type NostrEvent} from 'nostr-tools/pure';
import {npubEncode} from 'nostr-tools/nip19';
import test from 'node:test';
import {bech32, hex} from '@scure/base';
import {encode} from '@msgpack/msgpack';
import {createResourceService, type ResourceResolvers} from '../../src/resources/resource-service.ts';
import {checkManifestShape} from '../../src/resources/hashtree-bounds.ts';
import {createNativeResourceHttps} from '../../src/resources/native-resource-https.ts';
import {readHashtreeManifest} from '../../src/resources/hashtree-manifest.ts';
import {parseResourceURL, ResourceError} from '../../src/resources/resource-contract.ts';
import type {NativeRegistration} from '../../src/runtime/capability-protocol.ts';

const hash = (value: Uint8Array) => createHash('sha256').update(value).digest('hex');
const bytes = (hexadecimal: string) => Uint8Array.from(hex.decode(hexadecimal));
const registration: NativeRegistration = {sessionId:'test', generation:'host', epoch:1, user:'a'.repeat(64), publisher:'b'.repeat(64),
  version:'c'.repeat(64), appId:'tree-reader', instanceId:'reader', fixture:'published', domains:['resource'], resourceProfile:'hashtree-read-v1'};

function nhash(digest: string, key?: string) {
  const payload = bytes('0020' + digest + (key ? '0521' + key : ''));
  return 'htree://' + bech32.encode('nhash', bech32.toWords(payload), 256);
}
function environment(overrides: Partial<ResourceResolvers> = {}) {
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
    ...overrides,
  });
  return {objects, requests, store, service, bind(reg: NativeRegistration = registration) {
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

const publisherKey = new Uint8Array(32).fill(17);
const publisher = getPublicKey(publisherKey);
const tree = 'releases/Codec';
const mutable = `htree://${npubEncode(publisher)}/${encodeURIComponent(tree)}/a%20b.txt`;
const signRoot = (root: string, created_at: number, visibility: string[][] = [], kind = 30064): NostrEvent =>
  JSON.parse(JSON.stringify(finalizeEvent({
    kind, created_at, content:'', tags:[['d',tree], ['l','hashtree'], ['hash',root], ...visibility],
  }, publisherKey)));
const directory = (child: string, size: number) => encode({l:[{h:bytes(child),n:'a b.txt',s:size,t:0}],t:2});
const decoded = (result: Readonly<Record<string,unknown>> | null) =>
  new TextDecoder().decode((result?.value as {bytes:Uint8Array}).bytes);

test('Hashtree aliases open immutable files and chunked roots while directories never yield bytes', async () => {
  const h = environment();
  const file = h.store(new TextEncoder().encode('hello'));
  const manifest = h.store(encode({l:[{h:bytes(file),s:5,t:0}],t:1}));
  const folder = h.store(directory(file,5));
  const read = h.bind();
  assert.equal(decoded(await read('hashtree:' + nhash(file).slice(8), 'alias')), 'hello');
  assert.equal(decoded(await read(nhash(manifest).slice(8), 'chunks')), 'hello');
  await assert.rejects(read(nhash(folder), 'directory'), {code:'invalid-request'});
  await assert.rejects(read(nhash(file).slice(0,-1)+'x', 'checksum'), {code:'decode-failed'});
});

test('mutable roots select the latest verified coordinate and refresh on each read', async () => {
  let roots: ReturnType<typeof signRoot>[] = [];
  let lookups = 0;
  const h = environment({query:{async query(filters,_signal,active,publicOnly) {
    active(); lookups++;
    assert.equal(publicOnly,true);
    assert.deepEqual(filters,[{kinds:[30064,30078],authors:[publisher],'#d':[tree],limit:16}]);
    return roots.map(event => ({event}));
  }}});
  const old = h.store(directory(h.store(new TextEncoder().encode('old')),3));
  const next = h.store(directory(h.store(new TextEncoder().encode('new')),3));
  const first = signRoot(old,10,[],30078);
  const second = signRoot(next,10);
  const chosen = first.id < second.id ? 'old' : 'new';
  roots = [second,first];
  const read = h.bind();
  assert.equal(decoded(await read(mutable, 'first')),chosen);
  const replacement = h.store(directory(h.store(new TextEncoder().encode('after')),5));
  roots.push(signRoot(replacement,11));
  assert.equal(decoded(await read(mutable, 'refreshed')),'after');
  assert.equal(decoded(await read(mutable.replace(npubEncode(publisher),publisher.toUpperCase()), 'hex')),'after');
  assert.equal(lookups,3);
  await assert.rejects(read(mutable.slice(0,mutable.lastIndexOf('/')), 'directory'), {code:'invalid-request'});
  assert.equal(h.requests.every(value => /^https:\/\/blobs\.public\.org\/[a-f0-9]{64}$/.test(value)),true);
});

test('mutable root syntax, grant and private-mode refusal stay on the authorized path', async () => {
  let lookups = 0;
  const h = environment({query:{async query() {lookups++; return [];}}});
  for (const url of [mutable+'?q=1',mutable+'#link-visible',mutable+'#k=0',mutable+'#',
    mutable.replace('releases%2FCodec','bad%ZZ'), mutable.replace('a%20b.txt','%2F'),
    'htree://self/Tree/file', `htree://${publisher}:Tree/file`]) {
    assert.throws(() => parseResourceURL(url), {code:'invalid-request'});
  }
  const read = h.bind();
  await assert.rejects(read(mutable+'#private','private'), {code:'blocked-by-policy'});
  const {resourceProfile: _old, ...older} = registration;
  await assert.rejects(h.bind(older)(mutable, 'no-grant'), {code:'unsupported-scheme'});
  assert.equal(lookups,0);
  assert.deepEqual(h.requests,[]);
  await assert.rejects(read(mutable,'absent'), {code:'not-found'});
  assert.equal(lookups,1);
});

test('link-visible mutable roots keep the fragment and decryption key out of relay and storage requests', async () => {
  let event: ReturnType<typeof signRoot>;
  const relayInputs: unknown[] = [];
  const h = environment({query:{async query(filters,_signal,active) {
    active(); relayInputs.push(filters); return [{event}];
  }}});
  const plaintext = directory(h.store(new TextEncoder().encode('hello')),5);
  const rootKey = createHash('sha256').update(plaintext).digest();
  const derived = new Uint8Array(hkdfSync('sha256',rootKey,'hashtree-chk','encryption-key',32));
  const cipher = createCipheriv('aes-256-gcm',derived,new Uint8Array(12));
  const ciphertext = Buffer.concat([cipher.update(plaintext),cipher.final(),cipher.getAuthTag()]);
  const rootHash = h.store(ciphertext);
  const secret = new Uint8Array(32).fill(66);
  const maskedKey = rootKey.map((byte,index) => byte ^ secret[index]!);
  event = signRoot(rootHash,20,[['encryptedKey',hex.encode(maskedKey)]]);
  const read = h.bind();
  await assert.rejects(read(mutable,'missing-key'), {code:'blocked-by-policy'});
  assert.deepEqual(h.requests,[]);
  assert.equal(decoded(await read(mutable+'#k='+hex.encode(secret),'key')),'hello');
  assert.equal(h.requests.length,2);
  const outbound = JSON.stringify([relayInputs,h.requests]);
  for (const value of [hex.encode(secret),hex.encode(rootKey),hex.encode(maskedKey),'#k=','encryptedKey']) {
    assert.equal(outbound.includes(value),false);
  }
  await assert.rejects(read(mutable+'#k='+'11'.repeat(32),'bad-key'), {code:'decode-failed'});
  assert.equal(h.requests.length,3);
  event = {...event, sig:'0'.repeat(128)};
  await assert.rejects(read(mutable+'#k='+hex.encode(secret),'unverified-root'));
  assert.equal(h.requests.length,3);
});

test('cancelling a mutable-root lookup stops transfer even if the relay read returns late', async () => {
  const start = Promise.withResolvers<AbortSignal>();
  const end = Promise.withResolvers<readonly {event:ReturnType<typeof signRoot>}[]>();
  const h = environment({query:{async query(_filters,signal) {start.resolve(signal);return end.promise;}}});
  const root = h.store(new TextEncoder().encode('hello'));
  const session = h.service.bind(registration, () => {});
  const authority = {nativeToken:'lease', assertActive() {}};
  try {
    const pending = session.execute({type:'resource.bytes',id:'root',url:mutable},authority);
    const rejected = assert.rejects(pending,{code:'timeout'});
    const signal = await start.promise;
    await session.execute({type:'resource.cancel',id:'root'},authority);
    assert.equal(signal.aborted,true);
    end.resolve([{event:signRoot(root,20)}]);
    await rejected;
    assert.deepEqual(h.requests,[]);
  } finally {session.revoke();end.resolve([]);}
});
