import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const require = createRequire(import.meta.url);
const { installLockfile } = require('../../plugins/withPinnedPods.cjs');
const lock = readFileSync(path.join(root, 'native/ios/Podfile.lock'), 'utf8');
const section = name => lock.split(`\n${name}:\n`)[1]?.split('\n\n')[0] ?? '';

test('prebuild installs the reviewed pod lockfile', t => {
  const directory = mkdtempSync(path.join(tmpdir(), 'hypergolic-pods-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  installLockfile(root, directory);
  assert.equal(readFileSync(path.join(directory, 'Podfile.lock'), 'utf8'), lock);
  const app = JSON.parse(readFileSync(path.join(root, 'app.json'), 'utf8')).expo;
  assert(app.plugins.includes('./plugins/withPinnedPods.cjs'));
});

test('the lockfile matches the pinned Expo, React Native and codec versions', () => {
  const { dependencies } = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
  const { wrapperCommit } = require('../../plugins/native-codec-patches.json');
  for (const pod of [`Expo (${dependencies.expo})`, `React-Core (${dependencies['react-native']})`, 'libwebp (1.6.0)']) {
    assert(lock.includes(`\n  - ${pod}`), `${pod} is not locked; refresh native/ios/Podfile.lock.`);
  }
  assert(section('CHECKOUT OPTIONS').includes(wrapperCommit));
});

test('every downloaded pod has a podspec checksum and no machine path is recorded', () => {
  const downloaded = section('SPEC REPOS').split('\n').filter(line => line.startsWith('    - ')).map(line => line.slice(6).replaceAll('"', ''));
  const checksums = section('SPEC CHECKSUMS');
  assert(downloaded.length > 0);
  for (const pod of downloaded) assert.match(checksums, new RegExp(`^  "?${pod.replace(/[+]/g, '\\+')}"?: [a-f0-9]{40}$`, 'm'));
  assert.doesNotMatch(lock, /\/(?:Users|home|private)\//);
});

test('CI installs pods in deployment mode', () => {
  const workflow = readFileSync(path.join(root, '.github/workflows/ios-compile.yml'), 'utf8');
  assert.match(workflow, /^ +pod install --deployment$/m);
});
