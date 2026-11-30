import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {dirname, join} from 'node:path';

test('all 128 nearby peers remain listable and saved publication destinations bind only for their own napplet', t => {
  // Only this process needs Node's native-module mocks. Regular capability tests run with the usual flags.
  assert.ok(t.filePath);
  const worker=join(dirname(t.filePath),'neighbor-broker-worker.mts');
  const result=spawnSync(process.execPath,['--experimental-test-module-mocks',worker],{encoding:'utf8',timeout:20_000});
  assert.ifError(result.error);
  assert.equal(result.status,0,result.stderr);
});
