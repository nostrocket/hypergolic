import {identifier, publicKey, text, version} from '../storage/codec.ts';
import {fail} from '../storage/ports.ts';

export type IdentityPermissionScope = 'zaps' | 'blocks' | 'relay-direct';
/** Message access names one verified version. A card is present only while that access is temporary. */
export type IdentityListOwner = Readonly<{user: string; publisher: string; appId: string; scope?: IdentityPermissionScope; version?: string; card?: string}>;

export function owner(input: IdentityListOwner): IdentityListOwner {
  const {scope} = input;
  if (scope !== undefined && scope !== 'zaps' && scope !== 'blocks' && scope !== 'relay-direct') return fail('CORRUPT_STORAGE');
  const messages = scope === 'relay-direct';
  if (!messages && (input.version !== undefined || input.card !== undefined)) return fail('CORRUPT_STORAGE');
  return Object.freeze({user: publicKey(input.user), publisher: publicKey(input.publisher), appId: text(input.appId, 1024),
    ...(scope === undefined ? {} : {scope}), ...(messages ? {version: version(input.version)} : {}),
    ...(input.card === undefined ? {} : {card: identifier(input.card)})});
}
export const key = (value: IdentityListOwner) => JSON.stringify([value.user, value.publisher, value.appId, value.scope ?? null, value.version ?? null, value.card ?? null]);
