// Compares the shipped C with nostr-tools and @noble/hashes, which share no code with it.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { scrypt } from '@noble/hashes/scrypt.js';
import { decrypt, encrypt } from 'nostr-tools/nip49';

const program = process.argv[2];
const hex = value => Buffer.from(value).toString('hex');
const run = (...args) => execFileSync(program, args, { encoding: 'utf8' }).trim();
const nfkc = value => hex(value.normalize('NFKC'));
let checks = 0;
const same = (actual, expected) => { assert.equal(actual, expected); checks++; };

const salt = Uint8Array.from({ length: 16 }, (_, index) => index * 13);
for (const logN of [1, 2, 7, 12, 16]) {
  same(run('scrypt', hex('pleaseletmein'), hex(salt), String(logN)),
    hex(scrypt('pleaseletmein', salt, { N: 2 ** logN, r: 8, p: 1, dkLen: 32 })));
}
// 64 bytes is SHA-256's block: HMAC treats a longer password differently.
const secret = Uint8Array.from({ length: 32 }, (_, index) => index + 1);
for (const password of ['twelve chars', 'x'.repeat(64), 'y'.repeat(65), '\u212b\u2126\u1e9b\u0323 pass phrase', '🔑'.repeat(20)]) {
  same(hex(decrypt(run('encrypt', nfkc(password), hex(secret)), password)), hex(secret));
  for (const securityByte of [0, 1, 2]) {
    same(run('decrypt', nfkc(password), encrypt(secret, password, 8, securityByte)), hex(secret));
  }
}
same(run('decrypt', nfkc('wrong password'), encrypt(secret, 'right password', 8)), 'status -2');
same(run('decrypt', nfkc('zero key'), encrypt(new Uint8Array(32), 'zero key', 8)), 'status 0');
console.log(checks);
