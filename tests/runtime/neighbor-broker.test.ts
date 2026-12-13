import test, {type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {dirname, join} from 'node:path';

function exercise(t:TestContext,mode:string) {
  // Only this process needs Node's native-module mocks. Regular capability tests run with the usual flags.
  assert.ok(t.filePath);
  const worker=join(dirname(t.filePath),'neighbor-broker-worker.mts');
  const result=spawnSync(process.execPath,['--experimental-test-module-mocks',worker,mode],{encoding:'utf8',timeout:20_000});
  assert.ifError(result.error);
  assert.equal(result.status,0,result.stderr);
}
test('all 128 nearby peers remain listable and saved publication destinations bind only for their own napplet', t=>exercise(t,'saved'));
test('Outbox removes only affected native destinations before the same peer can regrant write access', t=>exercise(t,'withdraw'));
