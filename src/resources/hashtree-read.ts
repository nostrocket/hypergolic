import {hex} from '@scure/base';
import {hkdf} from '@noble/hashes/hkdf.js';
import {sha256} from '@noble/hashes/sha2.js';
import {readHashtreeManifest} from './hashtree-manifest.ts';
import type {HashtreeObject, HashtreeReference} from './hashtree-reference.ts';
import {RESOURCE_LIMITS, ResourceError} from './resource-contract.ts';

export type HashtreeDecrypt = (key: Uint8Array, nonce: Uint8Array, ciphertext: Uint8Array) => Promise<Uint8Array<ArrayBuffer>>;
type Ports = {read(hash: string): Promise<Uint8Array<ArrayBuffer>>; decrypt: HashtreeDecrypt; active(): void};
const salt = new TextEncoder().encode('hashtree-chk');
const info = new TextEncoder().encode('encryption-key');

async function plaintext(link: HashtreeObject, ports: Ports) {
  ports.active();
  // The transport verifies the stored digest before returning any bytes.
  const stored = await ports.read(link.hash);
  ports.active();
  if (!link.key) return stored;
  const randomized = link.key.length === 33 && link.key[0] === 2;
  const secret = link.key.length === 32 ? link.key : link.key.subarray(1);
  if (stored.length < (randomized ? 28 : 16)) throw new ResourceError('decode-failed');
  const aesKey = randomized ? secret : hkdf(sha256, secret, salt, info, 32);
  const nonce = randomized ? stored.subarray(0, 12) : new Uint8Array(12);
  let value: Uint8Array<ArrayBuffer>;
  try { value = await ports.decrypt(aesKey, nonce, randomized ? stored.subarray(12) : stored); }
  catch { throw new ResourceError('decode-failed'); }
  ports.active();
  if (!randomized && hex.encode(sha256(value)) !== hex.encode(secret)) throw new ResourceError('decode-failed');
  return value;
}

export async function readHashtree(reference: HashtreeReference, ports: Ports) {
  let bytes = await plaintext(reference, ports);
  // References carry no type. Canonical root manifests start with {l and end with their t marker.
  const manifest = bytes.length >= 7 && bytes[0] === 0x82 && bytes[1] === 0xa1 && bytes[2] === 0x6c &&
    bytes.at(-3) === 0xa1 && bytes.at(-2) === 0x74;
  let type = reference.path.length ? 2 : manifest && (bytes.at(-1) === 1 || bytes.at(-1) === 2) ? bytes.at(-1)! : 0;
  let expectedSize: number | undefined;
  for (const segment of reference.path) {
    if (type === 3) throw new ResourceError('unsupported-scheme');
    if (type !== 2) throw new ResourceError('not-found');
    const link = readHashtreeManifest(bytes, 2).find(entry => entry.name === segment);
    if (!link) throw new ResourceError('not-found');
    if (link.type < 2 && link.size > RESOURCE_LIMITS.fileBytes) throw new ResourceError('too-large');
    type = link.type;
    expectedSize = link.size;
    bytes = await plaintext(link, ports);
  }
  if (type === 0) {
    if (expectedSize !== undefined && bytes.length !== expectedSize) throw new ResourceError('decode-failed');
    return bytes;
  }
  if (type === 2 || type === 3) throw new ResourceError('invalid-request');
  const links = readHashtreeManifest(bytes, 1);
  const size = links.reduce((total, link) => total + link.size, 0);
  if (!Number.isSafeInteger(size) || size > RESOURCE_LIMITS.fileBytes) throw new ResourceError('too-large');
  if (expectedSize !== undefined && size !== expectedSize) throw new ResourceError('decode-failed');
  const result = new Uint8Array(size);
  let offset = 0;
  async function append(links: ReturnType<typeof readHashtreeManifest>, depth: number): Promise<void> {
    if (depth > 8) throw new ResourceError('too-large');
    async function appendLink(index: number): Promise<void> {
      const link = links[index];
      if (!link) return;
      const chunk = await plaintext(link, ports);
      if (link.type === 1) {
        const children = readHashtreeManifest(chunk, 1);
        if (children.reduce((total, child) => total + child.size, 0) !== link.size) throw new ResourceError('decode-failed');
        await append(children, depth + 1);
      } else {
        if (chunk.length !== link.size || chunk.length > result.length - offset) throw new ResourceError('decode-failed');
        result.set(chunk, offset);
        offset += chunk.length;
      }
      await appendLink(index + 1);
    }
    await appendLink(0);
  }
  await append(links, 1);
  ports.active();
  if (offset !== size) throw new ResourceError('decode-failed');
  return result;
}
