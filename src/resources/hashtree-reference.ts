import {bech32, hex} from '@scure/base';

export interface HashtreeObject {
  hash: string;
  key?: Uint8Array;
}
export interface HashtreeReference extends HashtreeObject {
  path: readonly string[];
}

export type MutableHashtreeRoot = Readonly<{publisher: string; tree: string; path: readonly string[]} &
  ({access:'public' | 'private'; secret?: never} | {access:'link'; secret:Uint8Array})>;
export type HashtreeAddress = Readonly<{kind:'immutable'; reference:HashtreeReference}> |
  Readonly<{kind:'mutable'; reference:MutableHashtreeRoot}>;

function pathEntries(segments: readonly string[]): readonly string[] {
  const path = segments.map(segment => decodeURIComponent(segment));
  if (path.length > 12 || path.some(segment => !segment || segment === '.' || segment === '..' ||
      /[/\\\u0000-\u001f\u007f]/u.test(segment))) throw Error('Invalid tree path');
  return Object.freeze(path);
}

export function hashtreeKey(bytes: unknown): Uint8Array {
  if (!(bytes instanceof Uint8Array) || (bytes.length !== 32 &&
      (bytes.length !== 33 || (bytes[0] !== 1 && bytes[0] !== 2)))) throw Error('Invalid Hashtree key');
  return bytes;
}

export function immutableHashtreeReference(value: string): HashtreeReference {
  const match = /^(?:htree:\/\/|hashtree:)?(nhash1[a-z0-9]+)(?:\/(.*))?$/.exec(value);
  if (!match || /[?#\\\s]/u.test(value)) throw Error('Invalid immutable reference');
  const path = pathEntries(match[2] === undefined ? [] : match[2].split('/'));
  const encoded = bech32.decode(match[1] as `nhash1${string}`, 256);
  const tlv = bech32.fromWords(encoded.words);
  let hash: string | undefined, key: Uint8Array | undefined;
  for (let i = 0; i < tlv.length;) {
    const type = tlv[i++], length = tlv[i++];
    if (length === undefined || length > tlv.length - i) throw Error('Invalid nhash field');
    const field = tlv.subarray(i, i + length);
    if (type === 0) {
      if (hash || length !== 32) throw Error('Invalid nhash digest');
      hash = hex.encode(field);
    } else if (type === 5) {
      if (key) throw Error('Duplicate nhash key');
      key = hashtreeKey(field);
    }
    i += length;
  }
  if (!hash) throw Error('Missing nhash digest');
  return {hash, path, ...(key ? {key} : {})};
}

export function mutableHashtreeRoot(value: string): MutableHashtreeRoot {
  if (!value.startsWith('htree://') || /[?\\:\s]/u.test(value.slice(8))) throw Error('Invalid tree URL');
  const [coordinate, fragment, extra] = value.slice(8).split('#');
  if (!coordinate || extra !== undefined) throw Error('Invalid tree URL');
  const [author, encodedTree, ...segments] = coordinate.split('/');
  if (!author || !encodedTree) throw Error('Missing tree coordinate');
  let publisher: string;
  if (/^[0-9a-f]{64}$/i.test(author)) publisher = author.toLowerCase();
  else {
    if (!/^npub1[a-z0-9]+$/.test(author)) throw Error('Invalid tree publisher');
    const decoded = bech32.decode(author as `npub1${string}`, 90);
    const rawKey = bech32.fromWords(decoded.words);
    if (decoded.prefix !== 'npub' || rawKey.length !== 32) throw Error('Invalid tree publisher');
    publisher = hex.encode(rawKey);
  }
  const tree = decodeURIComponent(encodedTree);
  if (!tree || tree === '.' || tree === '..' || /[\\\u0000-\u001f\u007f]/u.test(tree) ||
      new TextEncoder().encode(tree).length > 1024) throw Error('Invalid tree name');
  const path = pathEntries(segments);
  if (fragment === undefined) return {publisher, tree, path, access:'public'};
  if (fragment === 'private') return {publisher, tree, path, access:'private'};
  if (!/^k=[0-9a-f]{64}$/i.test(fragment)) throw Error('Invalid tree access');
  return {publisher, tree, path, access:'link', secret:hex.decode(fragment.slice(2))};
}
