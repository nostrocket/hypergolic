import test, {type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {dirname, join} from 'node:path';

function exercise(t:TestContext,mode:string) {
  // The link service keeps one live pair per process, and only its worker needs Node's native-module mocks.
  assert.ok(t.filePath);
  const worker=join(dirname(t.filePath),'neighbor-link-service-worker.mts');
  const result=spawnSync(process.execPath,['--experimental-test-module-mocks',worker,mode],{encoding:'utf8',timeout:30_000});
  assert.ifError(result.error);
  assert.equal(result.status,0,result.stderr);
  // Guards against a scenario that stops early because nothing keeps the process alive.
  assert.match(result.stdout,new RegExp(`^completed ${mode}$`,'m'));
}
test('nearby packets with forged events are never stored, delivered, acknowledged or forwarded', t=>exercise(t,'forged'));
test('nearby packets and publication receipts are bounded at their exact size limits', t=>exercise(t,'oversized'));
test('a full nearby queue drops the excess, keeps order and accepts packets again once drained', t=>exercise(t,'queue'));
test('publication receipts record only the active account\'s own signed events for the live peer', t=>exercise(t,'author'));
test('an account change while a packet is being stored discards it and every packet queued behind it', t=>exercise(t,'account-storing'));
test('a replacement account never receives a packet the previous account had started reading', t=>exercise(t,'replaced-reading'));
test('a replacement account discards a packet the previous account had started storing', t=>exercise(t,'replaced-storing'));
