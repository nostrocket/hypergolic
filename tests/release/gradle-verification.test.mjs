import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const require = createRequire(import.meta.url);
const plugin = require('../../plugins/withVerifiedGradle.cjs');
const metadata = readFileSync(path.join(root, 'native/gradle/verification-metadata.xml'), 'utf8');
const wrapper = 'distributionBase=GRADLE_USER_HOME\n' +
  'distributionUrl=https\\://services.gradle.org/distributions/gradle-9.4.1-bin.zip\nnetworkTimeout=10000\n';
const repositories = "allprojects {\n  repositories {\n    google()\n    maven { url 'https://www.jitpack.io' }\n  }\n}\n";

test('the Gradle download is pinned once and an unreviewed version stops prebuild', () => {
  const pinned = plugin.pinDistribution(wrapper);
  assert.match(pinned, new RegExp(`^distributionSha256Sum=${plugin.DISTRIBUTION_SHA256}$`, 'm'));
  assert.match(plugin.DISTRIBUTION_SHA256, /^[a-f0-9]{64}$/);
  assert.equal(plugin.pinDistribution(pinned), pinned);
  assert.throws(() => plugin.pinDistribution(wrapper.replace('9.4.1', '9.5.0')), /record its published checksum/);
  assert.throws(() => plugin.pinDistribution(`${wrapper}distributionSha256Sum=${'0'.repeat(64)}\n`), /checksum changed/);
});

test('both sources of JitPack are removed', () => {
  assert.doesNotMatch(plugin.removeJitPack(repositories), /jitpack/i);
  assert.match(plugin.removeJitPack(repositories), /google\(\)/);
  assert.throws(() => plugin.removeJitPack('maven { url = uri("https://jitpack.io/x") }'), /template changed/);
  const key = 'react.includeJitpackRepository';
  assert.deepEqual(plugin.disableJitPackProperty([{ type: 'property', key, value: 'true' }]),
    [{ type: 'property', key, value: 'false' }]);
});

test('prebuild installs the reviewed checksums', t => {
  const directory = mkdtempSync(path.join(tmpdir(), 'hypergolic-gradle-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  mkdirSync(path.join(directory, 'gradle/wrapper'), { recursive: true });
  const properties = path.join(directory, 'gradle/wrapper/gradle-wrapper.properties');
  writeFileSync(properties, wrapper);
  plugin.installChecksums(root, directory);
  assert.match(readFileSync(properties, 'utf8'), /^distributionSha256Sum=/m);
  assert.equal(readFileSync(path.join(directory, 'gradle/verification-metadata.xml'), 'utf8'), metadata);
  const app = JSON.parse(readFileSync(path.join(root, 'app.json'), 'utf8')).expo;
  assert(app.plugins.includes('./plugins/withVerifiedGradle.cjs'));
});

test('every recorded Android artifact has a SHA-256 checksum and nothing is trusted without one', () => {
  assert.match(metadata, /<verify-metadata>true<\/verify-metadata>/);
  assert.doesNotMatch(metadata, /<(?:trusted-artifacts|trust|ignored-keys|md5|sha1)\b/);
  const artifacts = metadata.match(/<artifact name="[^"]+">[\s\S]*?<\/artifact>/g) ?? [];
  assert(artifacts.length > 500, `Only ${artifacts.length} artifacts are recorded.`);
  for (const artifact of artifacts) assert.match(artifact, /<sha256 value="[a-f0-9]{64}"/);
});

test('the Android build tool is recorded for every supported development system', () => {
  const names = [...metadata.matchAll(/<artifact name="(aapt2-[^"]+-(linux|osx|windows)\.jar)">/g)];
  const versions = new Set(names.map(match => match[1].replace(/-(linux|osx|windows)\.jar$/, '')));
  assert(versions.size > 0);
  for (const version of versions) for (const system of ['linux', 'osx', 'windows']) {
    assert(names.some(match => match[1] === `${version}-${system}.jar`), `${version} lacks ${system}`);
  }
});
