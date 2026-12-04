import {bech32, hex} from '@scure/base';

export interface HashtreeObject {
  hash: string;
  key?: Uint8Array;
}
export interface HashtreeReference extends HashtreeObject {
  path: readonly string[];
}

export function hashtreeKey(bytes: unknown): Uint8Array {
  if (!(bytes instanceof Uint8Array) || (bytes.length !== 32 &&
      (bytes.length !== 33 || (bytes[0] !== 1 && bytes[0] !== 2)))) throw Error('Invalid Hashtree key');
  return bytes;
}

export function immutableHashtreeReference(value: string): HashtreeReference {
  const match = /^(?:htree:\/\/)?(nhash1[a-z0-9]+)(?:\/(.*))?$/.exec(value);
  if (!match || /[?#\\\s]/u.test(value)) throw Error('Invalid immutable reference');
  const path = match[2] === undefined ? [] : match[2].split('/').map(segment => decodeURIComponent(segment));
  if (path.length > 12 || path.some(segment => !segment || segment === '.' || segment === '..' || /[/\\\u0000-\u001f\u007f]/u.test(segment))) throw Error('Invalid tree path');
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
