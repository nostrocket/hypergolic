import { createCipheriv, createECDH, createHash, createPublicKey, verify, hkdfSync } from 'node:crypto';

// Public test scalars 1 and 2. Real peers generate fresh private keys and salts.
const domain = 'hypergolic-neighbor-ble-v1|';
const hash = text => createHash('sha256').update(text, 'ascii').digest();
function peer(role, scalar, saltStart) {
  const ecdh = createECDH('prime256v1');
  const secret = Buffer.alloc(32);
  secret[31] = scalar;
  const publicKey = ecdh.setPrivateKey(secret).getPublicKey('hex', 'uncompressed');
  const nonce = Buffer.from(Array.from({length: 32}, (_, index) => saltStart + index)).toString('hex');
  const commitment = hash(domain + [role, publicKey, nonce].join('|')).toString('hex');
  return { ecdh, publicKey, nonce, commitment };
}
const android = peer('android', 1, 0), ios = peer('ios', 2, 32);
const transcript = hash(domain + ['session', android.publicKey, android.nonce, ios.publicKey, ios.nonce].join('|'));
const shared = android.ecdh.computeSecret(ios.publicKey, 'hex');
const derive = label => Buffer.from(hkdfSync('sha256', shared, transcript, domain + label, 32));

function record(key, n, text) {
  const seq = Buffer.alloc(8);
  seq.writeBigUInt64BE(BigInt(n));
  const cipher = createCipheriv('aes-256-gcm', key, Buffer.concat([Buffer.alloc(4), seq]));
  cipher.setAAD(Buffer.concat([transcript, seq]));
  return Buffer.concat([seq, cipher.update(text, 'utf8'), cipher.final(), cipher.getAuthTag()]).toString('hex');
}
function fixture(p, label, message) {
  const key = derive(label);
  const approval = '["BA1"]';
  return { publicKey: p.publicKey, nonce: p.nonce, commitment: p.commitment,
    approval, approvalRecord: record(key, 1, approval), message, messageRecord: record(key, 2, message) };
}
// Fixed OpenSSL DER signatures for distinct test identities (private scalars 3 and 4).
// Verify them independently against the transcript and public point before exporting them.
function identity(role, scalar, signature) {
  const secret = Buffer.alloc(32);
  secret[31] = scalar;
  const point = createECDH('prime256v1').setPrivateKey(secret).getPublicKey();
  const publicKey = point.toString('hex');
  const jwk = {kty:'EC', crv:'P-256', x:point.subarray(1,33).toString('base64url'), y:point.subarray(33).toString('base64url')};
  const challenge = Buffer.from(domain + ['identity',role,transcript.toString('hex'),publicKey].join('|'), 'ascii');
  if (!verify('sha256', challenge, createPublicKey({key:jwk,format:'jwk'}), Buffer.from(signature,'hex'))) {
    throw new Error('Invalid peer identity vector');
  }
  return {publicKey, signature, peerKey:hash(point).toString('hex')};
}
const vector = {
  code: String(derive('compare').readUInt32BE(0) % 1_000_000).padStart(6, '0'),
  android: fixture(android, 'android-to-ios', '["EVENT",{"content":"nearby ✓"}]'),
  ios: fixture(ios, 'ios-to-android', '["OK","test-event"]'),
};
vector.android.identity = identity('android', 3, '304502207c8fbc2df17d16661aba80e0aaa38836bfa28c46a63b2d42c251b013e580f3a6022100c3f65e3f6822db592df66cecdd3e47c55806bbd1996ce772fa01a81c5d0a71f3');
vector.ios.identity = identity('ios', 4, '30450221008fe3797cce6f4d03ac93d2d348ddcc7760522d67801eac0324039a1dfe90724f022005b66946cbfaa67630ff9d1407d143c9f0f8ab3ec8f9fa643da84be4ec92bf5c');
process.stdout.write(JSON.stringify(vector, null, 2) + '\n');
