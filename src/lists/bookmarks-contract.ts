import {isRecord} from './napplet-recommendations.ts';

export const BOOKMARK_SUPPORT = Object.freeze({
  kind: 10003, type: 'bookmarks', addressable: false,
  supportedItemTypes: ['event'], privateItems: true, privateReadSelector: 'bookmarks.private.v1',
});
export const BOOKMARK_PREPARE = 'lists.prepareBookmarks';
export const BOOKMARK_PUBLISH = 'lists.publishBookmarks';
export const BOOKMARK_SUPPORT_REQUEST = 'lists.bookmarksAvailable';

export type BookmarkMutation = Readonly<{
  action: 'add' | 'remove';
  items: readonly string[];
  create: boolean;
}>;
export function isBookmarkMutation(message: Record<string, unknown>): boolean {
  return isRecord(message.list) && (message.list.kind === BOOKMARK_SUPPORT.kind || message.list.type === BOOKMARK_SUPPORT.type);
}
export function parseBookmarkMutation(message: Record<string, unknown>): BookmarkMutation | {error: string} {
  const {type, list, items, options} = message;
  if (type !== 'lists.add' && type !== 'lists.remove') return {error: 'unsupported'};
  if (!isBookmarkMutation(message) || !isRecord(list) || Object.keys(list).length !== 1 ||
    Object.keys(message).some(key => !['type', 'id', 'list', 'items', 'options'].includes(key))) return {error: 'invalid-list-ref'};
  if (options !== undefined && (!isRecord(options) || Object.keys(options).some(key => key !== 'create') ||
    'create' in options && typeof options.create !== 'boolean')) return {error: 'unsupported'};
  if (!Array.isArray(items) || items.length < 1 || items.length > 16) return {error: 'invalid-item'};
  const references: string[] = [];
  for (const item of items) {
    if (!isRecord(item)) return {error: 'invalid-item'};
    if (item.itemType !== 'event' || item.visibility !== 'private' ||
      Object.keys(item).some(key => !['itemType','visibility','value'].includes(key))) return {error: 'unsupported-item'};
    if (typeof item.value !== 'string' || !/^[0-9a-f]{64}$/.test(item.value)) return {error: 'invalid-item'};
    references.push(item.value);
  }
  return Object.freeze({action: type === 'lists.add' ? 'add' : 'remove',
    items: Object.freeze(references), create: isRecord(options) && options.create === true});
}
