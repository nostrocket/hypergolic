import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {prepareExternalFixtures} from './external-fixtures.mjs';
import {unavailableSummary} from './report-unavailable-fixtures.mjs';

const page = '<!doctype html><p>Neutral page</p>';
const pin = (appId, host) => ({appId, eventId: 'a'.repeat(64), url: `https://${host}/page`,
  sha256: createHash('sha256').update(page).digest('hex'), bytes: Buffer.byteLength(page)});
const up = pin('up', 'up.example'), down = pin('down', 'down.example');
const offline = () => { throw Object.assign(new TypeError('fetch failed'), {cause: {code: 'ETIMEDOUT'}}); };

async function fixture(t, pins, fetchPage) {
  const folder = await mkdtemp(join(tmpdir(), 'hypergolic-pages-'));
  t.after(() => rm(folder, {recursive: true, force: true}));
  const cache = pathToFileURL(`${folder}/`);
  return {folder, prepare: options => prepareExternalFixtures({pins, cache, fetchPage, delays: [0, 0], ...options})};
}

test('an unreachable host is retried, then reported without losing the other pages', async t => {
  let attempts = 0;
  const {folder, prepare} = await fixture(t, [up, down], async url => {
    if (url === up.url) return new Response(page);
    attempts++;
    return offline();
  });
  assert.deepEqual(await prepare(), {down: 'down.example: ETIMEDOUT'});
  assert.equal(attempts, 3);
  assert.equal(await readFile(join(folder, 'up.html'), 'utf8'), page);
  assert.deepEqual(await prepare(), {down: 'down.example: ETIMEDOUT'});
  assert.equal(attempts, 3, 'Test workers must reuse the recorded outcome');
  assert.deepEqual(await prepare({refresh: true, fetchPage: async () => new Response(page)}), {});
  assert.equal(await readFile(join(folder, 'down.html'), 'utf8'), page);
});

test('a temporary failure recovers on retry', async t => {
  let attempts = 0;
  const {prepare} = await fixture(t, [up], async () => ++attempts < 3 ? new Response('busy', {status: 503}) : new Response(page));
  assert.deepEqual(await prepare(), {});
});

test('changed or oversized bytes fail instead of skipping', async t => {
  for (const [body, message] of [[page.replace('N', 'M'), /digest changed/], [page.slice(1), /byte length changed/], [`${page} `, /exceeds/]]) {
    const {prepare} = await fixture(t, [up], async () => new Response(body));
    await assert.rejects(prepare(), message);
  }
});

test('a cached page is used offline and a corrupted one fails', async t => {
  const {folder, prepare} = await fixture(t, [up], offline);
  await writeFile(join(folder, 'up.html'), page);
  assert.deepEqual(await prepare({refresh: true}), {});
  await writeFile(join(folder, 'up.html'), page.replace('N', 'M'));
  await assert.rejects(prepare({refresh: true}), /digest changed/);
});

test('the summary counts only tests skipped for an unavailable page', () => {
  const spec = (status, description) => ({tests: [{status, annotations: description ? [{type: 'skip', description}] : []}]});
  const results = {suites: [{specs: [spec('skipped', 'Pinned page down unavailable (HTTP 503)'), spec('skipped', 'Chromium only')],
    suites: [{specs: [spec('skipped', 'Pinned page down unavailable (HTTP 503)'), spec('expected')]}]}]};
  assert.equal(unavailableSummary(results), '2 browser tests skipped because a pinned page was unavailable:\n\n- 2: Pinned page down unavailable (HTTP 503)\n');
  assert.equal(unavailableSummary({suites: []}), '');
});
