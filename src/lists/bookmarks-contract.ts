import {utf8Bytes} from '../storage/codec.ts';
import {memberList, parseMemberList, type MemberList} from './public-members.ts';
import {isRecord} from './napplet-recommendations.ts';

export const BOOKMARK_SUPPORT = Object.freeze({
  kind: 10003, type: 'bookmarks', addressable: false,
  supportedItemTypes: ['event'], privateItems: true,
});
export const BOOKMARK_PREPARE = 'lists.prepareBookmarks';
export const BOOKMARK_PUBLISH = 'lists.publishBookmarks';
export const BOOKMARK_SUPPORT_REQUEST = 'lists.bookmarksAvailable';

export type BookmarkMutation = Readonly<{
  action: 'add' | 'remove';
  items: readonly string[];
  create: boolean;
  title?: string;
  members?: MemberList;
}>;
export function isBookmarkMutation(message: Record<string, unknown>): boolean {
  return isRecord(message.list) && (!!memberList(message.list) || message.list.kind === BOOKMARK_SUPPORT.kind || message.list.type === BOOKMARK_SUPPORT.type);
}
export function parseBookmarkMutation(message: Record<string, unknown>): BookmarkMutation | {error: string} {
  const {type, list, items, options} = message;
  if (type !== 'lists.add' && type !== 'lists.remove') return {error: 'unsupported'};
  const members = memberList(list) && isRecord(list) ? parseMemberList(list) : undefined;
  if (!isBookmarkMutation(message) || !isRecord(list) || members === null || (!members && Object.keys(list).length !== 1) ||
    Object.keys(message).some(key => !['type', 'id', 'list', 'items', 'options'].includes(key))) return {error: 'invalid-list-ref'};
  if (options !== undefined && (!isRecord(options) || Object.keys(options).some(key => key !== 'create' && key !== 'title') ||
    'create' in options && typeof options.create !== 'boolean')) return {error: 'unsupported'};
  const title = isRecord(options) ? options.title : undefined;
  if (title !== undefined && (!members?.identifier || type !== 'lists.add' ||
    !isRecord(options) || options.create !== true || typeof title !== 'string' ||
    !title.trim() || /[\x00-\x1f\x7f]/.test(title) || utf8Bytes(title.trim()) > 256)) return {error:'unsupported'};
  if (!Array.isArray(items) || items.length < 1 || items.length > 16) return {error: 'invalid-item'};
  const references: string[] = [];
  for (const item of items) {
    if (!isRecord(item)) return {error: 'invalid-item'};
    // An unqualified remove would include encrypted entries. Only explicit public removal is supported.
    const supported = members
      ? item.itemType === 'pubkey' && (item.visibility === 'public' || type === 'lists.add' && item.visibility === undefined)
      : item.itemType === 'event' && item.visibility === 'private';
    if (!supported ||
      Object.keys(item).some(key => !['itemType','visibility','value'].includes(key))) return {error: 'unsupported-item'};
    if (typeof item.value !== 'string' || !/^[0-9a-f]{64}$/.test(item.value)) return {error: 'invalid-item'};
    references.push(item.value);
  }
  return Object.freeze({action: type === 'lists.add' ? 'add' : 'remove',
    ...(members ? {members} : {}), ...(title ? {title:title.trim()} : {}), items: Object.freeze(references), create: isRecord(options) && options.create === true});
}
