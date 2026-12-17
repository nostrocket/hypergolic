import {utf8Bytes} from '../storage/codec.ts';
import {isRecord} from './napplet-recommendations.ts';

export const MEMBER_LISTS = Object.freeze([
  {kind: 10000, type: 'mute-list', addressable: false},
  {kind: 30000, type: 'follow-sets', addressable: true},
  {kind: 39089, type: 'starter-packs', addressable: true},
].map(list => Object.freeze({...list, supportedItemTypes: ['pubkey'], privateItems: false})));

export type MemberList = Readonly<{kind: number; identifier?: string}>;
export function memberList(ref: unknown) {
  if (!isRecord(ref)) return;
  return MEMBER_LISTS.find(list => ref.kind === list.kind || ref.type === list.type);
}
export function parseMemberList(ref: Record<string, unknown>): MemberList | null {
  const spec = memberList(ref);
  if (!spec || ('kind' in ref) === ('type' in ref) ||
      Object.keys(ref).some(key => !['identifier','kind','type'].includes(key))) return null;
  if (!spec.addressable) return 'identifier' in ref ? null : {kind: spec.kind};
  const id = ref.identifier;
  if (typeof id !== 'string' || !id.trim() || utf8Bytes(id) > 256 ||
      /[\x00-\x1f\x7f]/.test(id)) return null;
  return Object.freeze({kind: spec.kind, identifier: id});
}

export function assertMemberTags(tags: readonly (readonly string[])[], list: MemberList) {
  const identifiers = tags.filter(tag => tag[0] === 'd');
  if (list.identifier !== undefined && (identifiers.length !== 1 || identifiers[0]?.[1] !== list.identifier)) {
    throw Error('ambiguous list address');
  }
  if (tags.some(tag => tag[0] === 'p' && (!tag[1] || !/^[a-f0-9]{64}$/.test(tag[1])))) {
    throw Error('invalid list member');
  }
}
