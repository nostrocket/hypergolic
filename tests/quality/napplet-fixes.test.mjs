import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';

const root = new URL('../../', import.meta.url);
const read = path => readFileSync(new URL(path, root), 'utf8');
const { fixes } = JSON.parse(read('config/napplet-fixes.json'));
const rule = 'AGENTS.md design rule 5: fix the general cause, or send the problem to the napplet\'s author.';

// This number may only go down.
const limit = 13;

// Napplets that Hypergolic bundles itself, the identifier of a user's napplet list,
// and the test key both hosts use.
const own = ['napplet-discovery', 'ux-lab', 'upload-lab', 'napplets'];
const bundled = ['src/runtime/bundled-catalog.ts', 'src/runtime/discovery-bundle.ts', 'src/shell/fixtures.ts',
  'src/napplets/embedded-test-fixture.ts', 'src/napplets/embedded-update-fixture.ts',
  // Generated library code with cryptographic constants.
  'runtime/src/legacy-recipe-modules.ts'];
const testKey = 'c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5';

const folders = ['src', 'runtime/src', 'modules/napplet-host/ios', 'modules/napplet-host/android/src/main/java'];
const shipped = folders.flatMap(folder => readdirSync(new URL(folder, root), { recursive: true })
  .map(name => `${folder}/${name.replaceAll('\\', '/')}`))
  .filter(path => /\.(ts|tsx|swift|kt|java)$/.test(path) && !/\.test\.tsx?$/.test(path) &&
    !/\/(Tests|Pods|build)\//.test(path));

/** Napplet names and release hashes that this source treats specially. */
function named(source) {
  const comparison = /(?<!typeof [\w.]*)(?:appId|identifier|reviewedPresentationApp\([^)]*\))\s*[!=]={1,2}\s*(['"])([a-z0-9][a-z0-9-]*)\1/g;
  return { apps: [...source.matchAll(comparison)].map(match => match[2]),
    hashes: source.match(/(?<![0-9a-f])[0-9a-f]{64}(?![0-9a-f])/g) ?? [] };
}

test('every napplet-specific fix has an owner, a removal condition and live code', () => {
  assert.equal(new Set(fixes.map(fix => fix.id)).size, fixes.length);
  for (const fix of fixes) {
    for (const field of ['what', 'owner', 'removeWhen']) assert.ok(fix[field]?.trim(), `${fix.id} needs ${field}`);
    const source = fix.files.map(read).join('\n');
    for (const release of fix.releases) for (const value of Object.values(release)) {
      assert.ok(source.includes(value), `${fix.id} lists ${value}, which its files no longer use. Remove it from the list.`);
    }
  }
});

test('the list of napplet-specific fixes does not grow', () => {
  const count = fixes.flatMap(fix => fix.releases).length;
  assert.ok(count <= limit, `${count} releases are listed and ${limit} are allowed. ${rule}`);
  assert.equal(count, limit, `The list shrank to ${count}. Lower the limit in this test to match.`);
});

test('shipped code names no napplet or release outside the list', () => {
  const files = new Map();
  for (const fix of fixes) for (const path of fix.files) {
    const values = files.get(path) ?? new Set();
    for (const release of fix.releases) for (const value of Object.values(release)) values.add(value);
    files.set(path, values);
  }
  assert.ok(shipped.length > 100);
  for (const path of shipped) {
    const { apps, hashes } = named(read(path));
    const allowed = files.get(path) ?? new Set();
    for (const app of apps) assert.ok(allowed.has(app) || own.includes(app), `${path} names the napplet ${app}. ${rule}`);
    if (bundled.includes(path)) continue;
    for (const hash of hashes) {
      assert.ok(allowed.has(hash) || hash === testKey, `${path} pins ${hash}. ${rule}`);
    }
  }
});

test('the check notices a pinned release and a named napplet', () => {
  assert.deepEqual(named(`if (pin.appId === 'some-napplet' && pin.eventId === '${'a1'.repeat(32)}') fix();`),
    { apps: ['some-napplet'], hashes: ['a1'.repeat(32)] });
  assert.deepEqual(named('input.claims.identifier == "some-napplet"').apps, ['some-napplet']);
  assert.deepEqual(named("reviewedPresentationApp(artifact) === 'some-napplet'").apps, ['some-napplet']);
  assert.deepEqual(named("typeof pin.appId !== 'string'").apps, []);
});
