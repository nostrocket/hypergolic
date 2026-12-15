import { createHash } from 'node:crypto';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { neventEncode } from 'nostr-tools/nip19';
import { finalizeEvent, generateSecretKey } from 'nostr-tools/pure';
import { isNappletIdentifier } from '../src/napplets/resolve-link.ts';
import { verifyArtifact, verifyManifest } from '../src/napplets/verified-artifact.ts';

const limit = 1024 * 1024;
class InputError extends Error {}

async function input(path) {
  const info = await stat(path);
  if (!info.isFile() || info.size > limit) throw new InputError('Expected a file no larger than 1 MiB.');
  return readFile(path);
}

// https://github.com/dskvr/nips/blob/c56ab13d448b9995db58885813e9901569a96218/5D.md#manifest
// A local 5129 has no named coordinate or remote blob hints.
function snapshotTags(source, bytes) {
  if (source?.kind !== 35129 || 'sig' in source || 'id' in source ||
      typeof source.content !== 'string' || !source.content.trim() ||
      !Array.isArray(source.tags) || !source.tags.every(tag =>
        Array.isArray(tag) && tag.length > 0 && tag.every(value => typeof value === 'string'))) {
    throw new InputError('Expected an unsigned kind 35129 manifest with content and tags.');
  }
  const names = source.tags.filter(([name]) => name === 'd');
  if (names.length !== 1 || names[0].length !== 2 || !isNappletIdentifier(names[0][1])) {
    throw new InputError('Expected one valid named napplet identifier.');
  }
  const singletons = new Set(['title', 'icon', 'preview', 'source', 'source-commit', 'source-archive']);
  const fields = source.tags.map(([name]) => name).filter(name => singletons.has(name));
  if (fields.length !== new Set(fields).size || source.tags.some(([name]) => name === 'a' || name === 'A')) {
    throw new InputError('Named manifests cannot repeat singleton fields or declare snapshot lineage.');
  }
  const hashes = source.tags.filter(([name]) => name === 'x');
  if (hashes.length !== 1 || hashes[0].length !== 2 || hashes[0][1] !== createHash('sha256').update(bytes).digest('hex')) {
    throw new InputError('Expected one x tag matching the exact HTML bytes.');
  }
  return source.tags.filter(([name]) => name !== 'd' && name !== 'server');
}

function sign(tags, content) {
  const secret = generateSecretKey();
  try {
    return finalizeEvent({ kind: 5129, created_at: Math.floor(Date.now() / 1000), tags, content }, secret);
  } finally {
    secret.fill(0);
  }
}

async function prepare(args) {
  if (args.length !== 3) {
    throw new InputError('Usage: node scripts/prepare-development-snapshot.mjs <index.html> <unsigned.json> <output-dir>');
  }
  const [htmlPath, manifestPath, directory] = args;
  const bytes = await input(htmlPath);
  // Preserve any UTF-8 BOM so encoding the JSON string reproduces the exact artifact.
  const html = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  const source = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(await input(manifestPath)));
  const event = sign(snapshotTags(source, bytes), source.content);
  const manifest = await verifyManifest({ kind: 5129, eventId: event.id }, event);
  await verifyArtifact(manifest, bytes);
  const envelope = JSON.stringify({ event, html });
  if (Buffer.byteLength(envelope) > limit) throw new InputError('The encoded snapshot exceeds 1 MiB.');
  await mkdir(directory, { recursive: true, mode: 0o700 });
  await writeFile(join(directory, event.id + '.napplet.json'), envelope, { flag: 'wx', mode: 0o600 });
  console.log(neventEncode({ id: event.id, kind: 5129 }));
}

try {
  await prepare(process.argv.slice(2));
} catch (error) {
  // Parser exceptions can include fragments of a private manifest.
  console.error(error instanceof InputError ? error.message : 'Could not read, verify or write the local snapshot.');
  process.exitCode = 1;
}
