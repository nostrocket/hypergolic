import { createCipheriv, createECDH, createHash, hkdfSync } from 'node:crypto';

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
const vector = {
  code: String(derive('compare').readUInt32BE(0) % 1_000_000).padStart(6, '0'),
  android: fixture(android, 'android-to-ios', '["EVENT",{"content":"nearby ✓"}]'),
  ios: fixture(ios, 'ios-to-android', '["OK","test-event"]'),
};
process.stdout.write(JSON.stringify(vector, null, 2) + '\n');
