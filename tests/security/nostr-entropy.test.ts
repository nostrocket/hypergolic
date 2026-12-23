import test from 'node:test';
import assert from 'node:assert/strict';
import { installNativeRandom, EntropyUnavailableError } from '../../src/security/native-random.ts';

test('real Nostr key generation and Schnorr signing use the installed provider and propagate its failure', async () => {
  let fail = false;
  const calls: number[] = [];
  // A deterministic test provider only. These keys/events never leave this process.
  installNativeRandom(globalThis, bytes => {
    calls.push(bytes.length);
    if (fail) throw new Error('test native failure');
    bytes.fill(37);
  });
  const previousRandom = Math.random;
  Math.random = () => { throw new Error('Weak random must not run'); };
  let key: Uint8Array | undefined;
  try {
    const { finalizeEvent, generateSecretKey, getPublicKey, verifyEvent } = await import('nostr-tools/pure');
    key = generateSecretKey();
    assert.equal(key.length, 32);
    assert.match(getPublicKey(key), /^[a-f0-9]{64}$/);
    const event = finalizeEvent({ kind: 1, created_at: 1, content: 'Local crypto test', tags: [] }, key);
    // Remove the library's cached verification symbol: verify actual serialized bytes.
    assert.equal(verifyEvent(JSON.parse(JSON.stringify(event))), true);
    assert.deepEqual(calls, [32, 48, 32]);
    fail = true;
    assert.throws(() => generateSecretKey(), EntropyUnavailableError);
    assert.throws(() => finalizeEvent({ kind: 1, created_at: 2, content: '', tags: [] }, key!), EntropyUnavailableError);
  } finally { key?.fill(0); Math.random = previousRandom; }
});
