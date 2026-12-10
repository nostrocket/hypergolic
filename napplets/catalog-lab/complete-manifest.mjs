import assert from 'node:assert/strict';
import {readFile, writeFile} from 'node:fs/promises';

// The pinned manifest plugin drops domains newer than its SDK registry.
const path = new URL('dist/.nip5a-manifest.json', import.meta.url);
const manifest = JSON.parse(await readFile(path, 'utf8'));
assert.equal(manifest.kind, 35129);
assert.equal(manifest.sig, undefined);
assert.equal(manifest.pubkey, undefined);
assert.deepEqual(manifest.tags.filter(([key]) => key === 'requires'), [['requires','intent']]);
manifest.tags.push(['requires','catalog']);
await writeFile(path, JSON.stringify(manifest,null,2) + '\n');
