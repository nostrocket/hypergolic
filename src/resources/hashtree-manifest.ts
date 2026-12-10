import {decode, encode} from '@msgpack/msgpack';
import {checkManifestShape} from './hashtree-bounds.ts';
import {hex} from '@scure/base';
import {hashtreeKey, type HashtreeObject} from './hashtree-reference.ts';
import {ResourceError} from './resource-contract.ts';

type Link = HashtreeObject & {type: number; size: number; name?: string};
const invalid = (): never => { throw new ResourceError('decode-failed'); };
const plain = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype;

const utf8 = new TextEncoder();
function compareNames(a: string, b: string) {
  const first = utf8.encode(a), second = utf8.encode(b);
  const common = Math.min(first.length, second.length);
  for (let i = 0; i < common; i++) if (first[i] !== second[i]) return first[i]! - second[i]!;
  return first.length - second.length;
}

function canonicalMetadata(value: unknown, depth: number): unknown {
  if (depth > 8) return invalid();
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return value;
  if (typeof value === 'number' && Number.isFinite(value) &&
      (!Number.isInteger(value) || Number.isSafeInteger(value))) return value;
  if (Array.isArray(value)) return value.map(child => canonicalMetadata(child, depth + 1));
  if (!plain(value)) return invalid();
  const keys = Object.keys(value).sort(compareNames);
  const fields = Object.fromEntries(keys.map(key => [key, canonicalMetadata(value[key], depth + 1)]));
  // Object.keys normally puts numeric property names first, which changes the wire ordering.
  return new Proxy(fields, {ownKeys: () => keys});
}

function readLink(value: unknown, directory: boolean): Link {
  if (!plain(value) || Object.keys(value).some(k => !['h','k','m','n','s','t'].includes(k))) return invalid();
  const {h, k, n, s, t, m} = value;
  if (!(h instanceof Uint8Array) || h.length !== 32 || typeof s !== 'number' || !Number.isSafeInteger(s) || s < 0 ||
      typeof t !== 'number' || !Number.isInteger(t) || t < 0 || t > (directory ? 3 : 1) ||
      (m !== undefined && !plain(m))) return invalid();
  if (directory ? typeof n !== 'string' || !n || n === '.' || n === '..' || /[/\u0000]/u.test(n) : n !== undefined) return invalid();
  return {hash: hex.encode(h), ...(k === undefined ? {} : {key: hashtreeKey(k)}), size: s, type: t,
    ...(typeof n === 'string' ? {name:n} : {})};
}

export function readHashtreeManifest(bytes: Uint8Array, expectedType: number) {
  if (bytes.length > 128 * 1024) throw new ResourceError('too-large');
  try {
    checkManifestShape(bytes);
    const node = decode(bytes, {maxArrayLength: 256, maxMapLength: 32, maxStrLength: 4096, maxBinLength: 33, maxExtLength: 0});
    if (!plain(node) || Object.keys(node).join(',') !== 'l,t' || node.t !== expectedType || !Array.isArray(node.l)) return invalid();
    const links = node.l.map(link => readLink(link, expectedType === 2));
    if (expectedType === 2 && links.some((link, i) => i > 0 && compareNames(links[i - 1]!.name!, link.name!) >= 0)) return invalid();
    const fields = node.l.map(value => {
      const link = value as Record<string, unknown>;
      return Object.fromEntries(Object.keys(link).sort().map(key =>
        [key, key === 'm' ? canonicalMetadata(link[key], 0) : link[key]]));
    });
    // Compare canonical bytes to reject duplicate map keys and lossy numeric or string decoding.
    const canonical = encode({l: fields, t: node.t}, {maxDepth: 16});
    if (canonical.length !== bytes.length || canonical.some((v, i) => v !== bytes[i])) return invalid();
    return links;
  } catch { return invalid(); }
}
