import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
const root = createRequire(import.meta.url);
const expo = createRequire(root.resolve('expo/package.json'));
const plugins = createRequire(expo.resolve('@expo/config-plugins/package.json'));
const xcode = createRequire(plugins.resolve('xcode/package.json'));
const plist = xcode('simple-plist');
const installed = createRequire(xcode.resolve('simple-plist/package.json'));

test('the Xcode project reader keeps its property list behavior with the overridden plist', t => {
  const folder = mkdtempSync(join(tmpdir(), 'hypergolic-plist-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const value = { _XCCurrentVersionName: 'Model 2.xcdatamodel', list: ['<&>', true, 3], date: new Date(0) };
  assert.deepEqual(plist.parse(plist.stringify(value)), value);
  for (const [name, write] of [['xml', plist.writeFileSync], ['binary', plist.writeBinaryFileSync]]) {
    const file = join(folder, name);
    write(file, value);
    assert.deepEqual(plist.readFileSync(file), value);
  }
});

// Regression for GHSA-rwwr-mcmf-whxp: an array that contains itself recursed without a limit.
test('plist rejects a self-referencing binary property list without exhausting the stack', () => {
  const trailer = Buffer.alloc(32);
  trailer[6] = 1; trailer[7] = 1; trailer[15] = 1; trailer[31] = 10;
  const bytes = Buffer.concat([Buffer.from('bplist00'), Buffer.from([0xa1, 0x00, 0x08]), trailer]);
  assert.throws(() => installed('plist').parse(bytes), error => !(error instanceof RangeError));
});
