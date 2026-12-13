import {hex} from '@scure/base';
import type {RelayQueryService} from '../network/native-relay-query.ts';
import {parseQueryFilters, selectQueryEvents, verifyQueryEvent} from '../network/relay-query-contract.ts';
import type {HashtreeReference, MutableHashtreeRoot} from './hashtree-reference.ts';
import {ResourceError} from './resource-contract.ts';

const digest = /^[0-9a-f]{64}$/i;

export async function resolveHashtreeRoot(root: MutableHashtreeRoot, query: RelayQueryService | undefined,
  signal: AbortSignal, active: () => void): Promise<HashtreeReference> {
  active();
  // An owner-decryption permission is separate from public and link-visible reads.
  if (root.access === 'private') throw new ResourceError('blocked-by-policy');
  if (!query) throw new ResourceError('unsupported-scheme');
  const filters = parseQueryFilters([{kinds:[30064,30078], authors:[root.publisher], '#d':[root.tree], limit:16}]);
  const rows = await query.query(filters, signal, active, true);
  active();
  if (rows.length > 16) throw new ResourceError('decode-failed');
  const events = [];
  for (const row of rows) {
    try {
      const event = verifyQueryEvent(row.event, filters);
      if (event.tags.some(([name, label]) => name === 'l' && label === 'hashtree')) events.push(event);
    } catch { throw new ResourceError('decode-failed'); }
  }
  const event = selectQueryEvents(events, filters)[0]?.event;
  if (!event) throw new ResourceError('not-found');
  const field = (name: string): string | undefined => {
    const tags = event.tags.filter(tag => tag[0] === name);
    if (tags.length > 1 || tags.length === 1 && tags[0]!.length !== 2) throw new ResourceError('decode-failed');
    return tags[0]?.[1];
  };
  const labels = event.tags.filter(tag => tag[0] === 'l' && tag[1] === 'hashtree');
  if (field('d') !== root.tree || labels.length !== 1 || labels[0]!.length !== 2) throw new ResourceError('decode-failed');
  const hash = field('hash') ?? (event.kind === 30078 ? event.content : '');
  if (!digest.test(hash)) throw new ResourceError('decode-failed');
  const publicKey = field('key'), encryptedKey = field('encryptedKey'), privateKey = field('selfEncryptedKey');
  if ([publicKey, encryptedKey, privateKey].filter(value => value !== undefined).length > 1) throw new ResourceError('decode-failed');
  if (privateKey !== undefined || encryptedKey !== undefined && root.access !== 'link' ||
      root.access === 'link' && encryptedKey === undefined) throw new ResourceError('blocked-by-policy');
  const encoded = publicKey ?? encryptedKey;
  if (encoded === undefined) return {hash:hash.toLowerCase(), path:root.path};
  if (!digest.test(encoded)) throw new ResourceError('decode-failed');
  const key = hex.decode(encoded);
  if (root.secret) {
    for (let index = 0; index < key.length; index++) key[index] = key[index]! ^ root.secret[index]!;
  }
  return {hash:hash.toLowerCase(), key, path:root.path};
}
