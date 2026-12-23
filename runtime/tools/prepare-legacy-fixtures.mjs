import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';
import {announceUnavailable, prepareExternalFixtures} from './external-fixtures.mjs';
const root = new URL('../', import.meta.url);
const manifest = JSON.parse(await readFile(new URL('fixtures/legacy-manifest.json', root), 'utf8'));
function validate(pin) {
  assert(['recipe-cards', 'longform'].includes(pin.appId));
  assert(/^[a-f0-9]{64}$/.test(pin.eventId) && /^[a-f0-9]{64}$/.test(pin.sha256));
  assert(Number.isSafeInteger(pin.bytes) && pin.bytes > 0 && pin.bytes <= 128 * 1024);
  const url = new URL(pin.url);
  assert.equal(url.protocol, 'https:'); assert.equal(url.hostname, 'zencrown.relay2aeon.quest');
  assert.equal(url.port, ''); assert.equal(url.username, ''); assert.equal(url.password, '');
  assert.equal(url.href, url.origin + '/' + pin.sha256);
}
export async function prepareLegacyFixtures(options = {}) {
  manifest.forEach(validate);
  return prepareExternalFixtures({pins: manifest, cache: new URL('.test-fixtures/legacy/', root),
    archive: process.env.HYPERGOLIC_LEGACY_FIXTURES, ...options});
}
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  announceUnavailable(await prepareLegacyFixtures({refresh: true}));
}
