import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test, { type TestContext } from 'node:test';
import { resolvePublishedReference } from '../../src/napplets/resolve-link.ts';
import { verifyArtifact, verifyManifest } from '../../src/napplets/verified-artifact.ts';

const script = resolve('scripts/prepare-development-snapshot.mjs');
const html = '<!doctype html><html><head><title>Example</title></head>\r\n<body>café</body></html>\n';
const digest = (text: string) => createHash('sha256').update(text).digest('hex');
const metadata = [['title', 'Example'], ['z', 'reader'], ['i', 'napplet:reader/open', 'url'], ['R', 'storage'], ['O', 'theme']];
const source = {
  kind: 35129, content: 'Read a document.',
  tags: [['d', 'example'], ...metadata, ['server', 'https://blossom.example.org'], ['x', digest(html)]],
};

async function fixture(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'development-snapshot-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const page = join(dir, 'index.html'), manifest = join(dir, 'unsigned.json'), output = join(dir, 'output');
  async function run(text = html, json = JSON.stringify(source)) {
    await writeFile(page, text);
    await writeFile(manifest, json);
    return spawnSync(process.execPath, [script, page, manifest, output], { encoding: 'utf8', cwd: dir });
  }
  return { dir, output, run };
}

test('local snapshots preserve exact bytes and declarations with a fresh signer and no key export', async t => {
  const { dir, output, run } = await fixture(t);
  const publishers = new Set<string>();
  const files = [];
  for (let i = 0; i < 2; i++) {
    const result = await run();
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /^nevent1[a-z0-9]+\n$/);
    assert.doesNotMatch(result.stderr, /nsec1|[a-f0-9]{64}/);
    const reference = resolvePublishedReference(result.stdout.trim());
    assert.equal(reference.kind, 5129);
    const filename = reference.eventId + '.napplet.json';
    files.push(filename);
    const raw = await readFile(join(output, filename), 'utf8');
    const { event } = JSON.parse(raw);
    assert.equal(raw, JSON.stringify({ event, html }));
    assert.deepEqual(Object.keys(event).sort(), ['content', 'created_at', 'id', 'kind', 'pubkey', 'sig', 'tags']);
    assert.deepEqual(event.tags, [...metadata, ['x', digest(html)]]);
    assert.equal(event.content, source.content);
    const verified = await verifyManifest(reference, event);
    assert.equal((await verifyArtifact(verified, Buffer.from(html))).htmlHash, digest(html));
    publishers.add(verified.pubkey);
  }
  assert.equal(publishers.size, 2);
  assert.deepEqual((await readdir(output)).sort(), files.sort());
  assert.deepEqual((await readdir(dir)).sort(), ['index.html', 'output', 'unsigned.json']);
});

test('rejects changed HTML, malformed declarations, signed inputs and invalid HTML before writing', async t => {
  const { run, dir } = await fixture(t);
  for (const [text, json] of [
    [html.trim(), JSON.stringify(source)],
    [html, JSON.stringify({ ...source, tags: [...source.tags, ['x', digest(html)]] })],
    [html, JSON.stringify({ ...source, tags: [...source.tags, ['d', 'second']] })],
    [html, JSON.stringify({ ...source, tags: [...source.tags, ['title', 'second']] })],
    [html, JSON.stringify({ ...source, tags: [...source.tags, ['A', 'lineage']] })],
    [html, JSON.stringify({ ...source, tags: [...source.tags, ['O', 'storage']] })],
    [html, JSON.stringify({ ...source, sig: 'private-marker' })],
    [html, 'private-marker'],
    ['broken', JSON.stringify({ ...source, tags: [['d', 'example'], ['x', digest('broken')]] })],
  ]) {
    const result = await run(text, json);
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
    assert.doesNotMatch(result.stderr, /private-marker|nsec1/);
  }
  assert.deepEqual((await readdir(dir)).sort(), ['index.html', 'unsigned.json']);
});

test('enforces the 1 MiB limit after JSON escaping', async t => {
  const { run, dir } = await fixture(t);
  const large = html.replace('café', '"'.repeat(530_000));
  const result = await run(large, JSON.stringify({ ...source, tags: [['d', 'example'], ['x', digest(large)]] }));
  assert.equal(result.status, 1);
  assert.match(result.stderr, /encoded snapshot exceeds 1 MiB/);
  assert.deepEqual((await readdir(dir)).sort(), ['index.html', 'unsigned.json']);
});
