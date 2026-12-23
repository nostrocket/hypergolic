import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const root = new URL('../../', import.meta.url);

// Both native builds stop when these inputs change. Catch it here, minutes earlier.
for (const [platform, directory] of [['Android', 'android/src/main/assets/notices'], ['iOS', 'ios/Resources/notices']]) {
  test(`the reviewed ${platform} notices match the current dependency inputs`, async () => {
    const manifest = JSON.parse(await readFile(new URL(`modules/napplet-host/${directory}/manifest.json`, root), 'utf8'));
    const inputs = Object.entries(manifest.mainJavaScriptProfile.dependencyInputs);
    assert(inputs.length > 2);
    for (const [name, expected] of inputs) {
      const actual = createHash('sha256').update(await readFile(new URL(name, root))).digest('hex');
      assert.equal(actual, expected, `${name} changed. Follow "When dependency inputs change" in docs/native-dependency-notices.md`);
    }
  });
}
