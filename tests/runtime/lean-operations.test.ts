import assert from 'node:assert/strict';
import test from 'node:test';
import {finalizeEvent, generateSecretKey} from 'nostr-tools/pure';
import {createKeysSession} from '../../runtime/src/keys-adapter.ts';
import {CvmEndpoint} from '../../src/cvm/cvm-session.ts';
import {NappletHashMismatchError, verifyArtifact, verifyManifest} from '../../src/napplets/verified-artifact.ts';
import {loadTrace, sends} from '../reference-shell/trace.mts';

test('Lean keys preserves registration and duplicate-action replies with an unbound shortcut', () => {
  const {steps} = loadTrace('keys');
  const messages: object[] = [];
  const host = createKeysSession(message => messages.push(message), () => true, {
    async claim() { throw new Error('The unbound shortcut must not reach the native registry'); },
    release() {},
  });
  try {
    const first = steps[3];
    host.receive(first.input.msg);
    const [ack, bindings] = sends(first).map(row => row.msg);
    // defaultKey is a suggestion. This shell leaves Ctrl+S unbound.
    const {binding, ...unbound} = ack;
    assert.equal(binding, first.input.msg.action.defaultKey);
    assert.deepEqual(messages.splice(0), [unbound, {type: bindings.type, bindings: []}]);
    host.receive(steps[4].input.msg);
    assert.deepEqual(messages, []);
    host.receive(steps[5].input.msg);
    assert.deepEqual(messages, sends(steps[5]).map(row => row.msg));
  } finally { host.close(); }
});

test('occupied KEYS shortcuts stay with their owner and release on unregister or close', async () => {
  const holders = new Map<string, string>();
  const authority = {
    async claim(key: string, lease: string) {
      if (holders.has(key)) return false;
      holders.set(key, lease);
      return true;
    },
    release(key: string, lease: string) {
      if (holders.get(key) === lease) holders.delete(key);
    },
  };
  type Session = ReturnType<typeof createKeysSession>;
  const replies: object[] = [];
  const first = createKeysSession(message => replies.push(message), () => true, authority);
  const second = createKeysSession(message => replies.push(message), () => true, authority);
  const third = createKeysSession(message => replies.push(message), () => true, authority);
  const register = async (session: Session, actionId: string, expected: string | undefined) => {
    session.receive({type:'keys.registerAction', id:actionId, action:{id:actionId, label:actionId, defaultKey:'q'}});
    await Promise.resolve();
    assert.deepEqual(replies.splice(0), [
      {type:'keys.registerAction.result', id:actionId, actionId, ...(expected ? {binding:expected} : {})},
      {type:'keys.bindings', bindings:expected ? [{actionId, key:expected}] : []},
    ]);
  };
  const unregister = (session: Session, actionId: string) => {
    session.receive({type:'keys.unregisterAction', actionId});
    assert.deepEqual(replies.splice(0), [{type:'keys.bindings', bindings:[]}]);
  };
  try {
    await register(first, 'owner', 'Q');
    const originalLease = holders.get('Q');
    await register(second, 'collision', undefined);
    unregister(second, 'collision');
    assert.equal(holders.get('Q'), originalLease);
    unregister(first, 'owner');
    assert.equal(holders.size, 0);
    await register(second, 'after-unregister', 'Q');
    second.close();
    assert.equal(holders.size, 0);
    await register(third, 'after-close', 'Q');
  } finally {
    first.close();
    second.close();
    third.close();
  }
});

test('Lean cvm returns a correlated unsupported registry-list reply', async () => {
  const step = loadTrace('cvm').steps[6];
  const scope = {endpoint: 'guest', generation: 'one', sourceRevision: 'one', epoch: 1, identity: '1'.repeat(64),
    publisher: '2'.repeat(64), appId: 'fixture', version: '3'.repeat(64), instance: 'one'};
  const endpoint = new CvmEndpoint(scope, {now: () => 0, assertCurrent() {},
    async review() {return assert.fail('Unsupported operation requested review');},
    async open() {return assert.fail('Unsupported operation opened a session');}});
  try { assert.deepEqual([await endpoint.dispatch(step.input.msg)], sends(step).map(row => row.msg)); }
  finally { endpoint.revoke(); }
});

test('Lean sha256 rejects artifact bytes that differ from the signed hash', async () => {
  const step = loadTrace('sha256').steps[3];
  const {manifest, bytes, w} = step.input;
  assert.deepEqual(step.outputs, [{t: 'rejected', w, error: {t: 'hashMismatch'}}]);
  // The upstream manifest is unsigned. Authenticate the same tags locally before checking the bytes.
  const event = finalizeEvent({kind: manifest.kind, tags: manifest.tags, content: manifest.content, created_at: 1}, generateSecretKey());
  const identifier = manifest.tags.find(([key]: string[]) => key === 'd')[1];
  const verified = await verifyManifest({kind: 35129, pubkey: event.pubkey, identifier, relayHints: []}, JSON.parse(JSON.stringify(event)));
  await assert.rejects(verifyArtifact(verified, Buffer.from(bytes, 'base64')), NappletHashMismatchError);
});
