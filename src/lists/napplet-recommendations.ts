/** NAP-LISTS app-curation profile: public addresses in the user's named napplets list. */
export const APP_CURATION_LIST = Object.freeze({
  kind: 30267, type: 'app-curation-sets', addressable: true,
  supportedItemTypes: ['address'], privateItems: false,
});
export const LIST_PREPARE = 'lists.prepareRecommendation';
export const LIST_PUBLICATION_PREFIX = 'lists-publish-';

export function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

export function listHeader(value: unknown) {
  if (!isRecord(value) || !['lists.supported', 'lists.add', 'lists.remove'].includes(String(value.type)) ||
      typeof value.id !== 'string' || !/^[!-~]{1,128}$/u.test(value.id)) return null;
  return {type: String(value.type), id: value.id};
}

export type RecommendationItem = Readonly<{coordinate:string; relay?:string; label?:string; publicOnly:boolean}>;
export type RecommendationChange = Readonly<{action:'add' | 'remove'; items:readonly RecommendationItem[];
  create:boolean; metadata:readonly string[][]}>;
export function recommendationMutation(message: Record<string, unknown>): RecommendationChange | {error:string} {
  const {list, items, options} = message;
  if (!isRecord(list) || Object.hasOwn(list, 'kind') === Object.hasOwn(list, 'type')) return {error:'invalid-list-ref'};
  if (list.kind !== APP_CURATION_LIST.kind && list.type !== APP_CURATION_LIST.type) return {error:'unsupported-list'};
  if (!list.identifier) return {error:'missing-identifier'};
  if (list.identifier !== 'napplets') return {error:'unsupported-list'};
  if (Object.keys(list).length !== 2 || Object.keys(message).some(k=>!['type','id','list','items','options'].includes(k))) return {error:'invalid-list-ref'};
  if (message.type !== 'lists.add' && message.type !== 'lists.remove') return {error:'unsupported'};
  if (options !== undefined && (!isRecord(options) || Object.keys(options).some(k=>!['create','title','description','image'].includes(k)) ||
      ('create' in options && typeof options.create !== 'boolean'))) return {error:'unsupported'};
  const metadata:string[][] = [];
  if (isRecord(options)) for (const key of ['title','description','image']) {
    const value=options[key];
    if (value === undefined) continue;
    if (typeof value !== 'string' || value.length>1024) return {error:'unsupported'};
    metadata.push([key,value]);
  }
  if (!Array.isArray(items) || items.length>16) return {error:'invalid-item'};
  const captured:RecommendationItem[] = [];
  for (const item of items) {
    if (!isRecord(item)) return {error:'invalid-item'};
    if (item.visibility==='private') return {error:'private-items-unsupported'};
    if (item.itemType!=='address' || (item.visibility!==undefined && item.visibility!=='public') ||
      Object.keys(item).some(k=>!['itemType','value','visibility','relay','label'].includes(k))) return {error:'unsupported-item'};
    if (typeof item.value!=='string' || item.value.length>512 || !/^35129:[0-9a-f]{64}:.+$/u.test(item.value) ||
      /[\u0000-\u001f\u007f]/u.test(item.value)) return {error:'invalid-item'};
    if ((item.relay!==undefined && (typeof item.relay!=='string' || item.relay.length>512)) ||
        (item.label!==undefined && (typeof item.label!=='string' || item.label.length>256))) return {error:'invalid-item'};
    captured.push({coordinate:item.value,publicOnly:item.visibility==='public',...(item.relay!==undefined?{relay:item.relay as string}:{}),
      ...(item.label!==undefined?{label:item.label as string}:{})});
  }
  return {action: message.type==='lists.add'?'add':'remove',items:captured,create:isRecord(options)&&options.create===true,metadata};
}
