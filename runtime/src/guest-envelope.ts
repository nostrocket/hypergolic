import {listHeader} from '../../src/lists/napplet-recommendations';
import { outboxReadFailure } from '../../src/outbox/query-contract';
import { captureOutboxPublishOptions } from '../../src/outbox/publication-contract';
import { resourceFailure } from '../../src/resources/resource-contract';
import { IDENTITY_OPERATIONS, identityFailure, parseCapabilityRequest, queryFailure, storageFailure } from '../../src/runtime/capability-protocol';
import {COMMON_OPERATIONS,parseCommonRequest,commonFailure} from '../../src/common/common-contract';
import {parseOutboxSubscribe,parseOutboxClose} from '../../src/outbox/subscription-contract';
import {parseConfigMessage} from '../../src/presentation/config-contract';
import {parseNotifyMessage} from '../../src/presentation/notify-contract';
import { parseRoutingMessage } from '../../src/routing/routing-contract';
import {CVM_OPERATIONS} from '../../src/cvm/cvm-contract';
import { linkDenied, linkRequestId } from '../../src/links/link-contract';
import { parseUploadRequest, UploadError, UPLOAD_LIMITS } from '../../src/uploads/upload-contract';
import { text } from '../../src/storage/codec';
import { parseRelaySubscribe, parseRelayClose } from '../../src/network/relay-subscription-contract';

const privilegedRequests = new Set([...COMMON_OPERATIONS,'identity.getPublicKey', 'identity.getRelays', 'identity.getProfile',
  'identity.getFollows', 'identity.getMutes', 'identity.getBlocked', 'identity.getList',
  'identity.getZaps', 'identity.getBadges', 'count.query', 'storage.get', 'storage.set', 'storage.remove', 'storage.keys', 'relay.query', 'outbox.query', 'outbox.getEvent', 'outbox.resolveRelays', 'outbox.publish', 'resource.info', 'resource.bytes', 'resource.bytesMany', 'resource.cancel']);
const additionalCorrelatedRequests = new Set(['lists.supported','lists.add','lists.remove','relay.publish', 'relay.publishEncrypted', 'inc.subscribe', 'theme.get', 'link.open', 'upload.info',
  'upload.upload', 'upload.status', 'intent.invoke', 'intent.available', 'intent.handlers', 'inc.channel.open',
  'inc.channel.list', 'config.get', 'config.registerSchema', 'keys.registerAction', 'notify.send',
  'notify.permission.request', 'media.session.create', ...CVM_OPERATIONS]);

/** Project only small correlation headers. Over-limit payloads never reach capability adapters. */
export function quotaReply(value: unknown, domains: readonly string[], error: 'quota-exceeded' | 'invalid-request' = 'quota-exceeded', account?: string): object | null {
  if (!value || typeof value !== 'object') return null;
  const {type, id, subId} = value as Record<string, unknown>;
  if (typeof type !== 'string' || type.length > 64 || !domains.includes(type.split('.')[0]!) ||
      typeof id !== 'string' || !id.length || id.length > 128 || new TextEncoder().encode(id).length > 128) return null;

  if (type === 'catalog.get' || ['system.naps','system.services','system.relays','system.eventCache','system.media','system.nappletStorage','system.scopes','system.scope'].includes(type)) return {type:type + '.result', id, error};
  if (type.startsWith('neighbor.')) return {type: type + '.result', id, error: error === 'quota-exceeded' ? 'denied' : 'invalid'};
  if (type === 'intent.__decodeAddress') return {type:type + '.result', id, error};
  if (type === 'count.query') return {type:'count.query.result',id,ok:false,error:error === 'quota-exceeded' ? 'too-expensive' : 'invalid-filter'};
  if (type.startsWith('fs.')) return {type:type + '.result',id,error};
  if (type === 'relay.subscribe' || type === 'outbox.subscribe') {
    if (typeof subId !== 'string' || !subId.length || subId.length > 128 || new TextEncoder().encode(subId).length > 128) return null;
    return {type: type === 'relay.subscribe' ? 'relay.closed' : 'outbox.closed', subId, reason: error};
  }
  if (!privilegedRequests.has(type) && !additionalCorrelatedRequests.has(type)) return null;
  if (type === 'resource.cancel') return null;
  const header = {type, id};
  const denial = commonFailure(header, error) ?? outboxReadFailure(header, error) ??
    resourceFailure(header, error) ?? storageFailure(header, error) ?? queryFailure(header, error);
  if (denial) return denial;
  const identity = IDENTITY_OPERATIONS.find(operation => operation === type);
  if (identity === 'identity.getPublicKey') return account === undefined ? null : {type:type+'.result', id, pubkey:account};
  if (identity) return identityFailure({type:identity, id}, error);
  if (type === 'relay.publishEncrypted') return {type:type+'.result', id, ok:false, error:'publish denied'};
  if (type === 'relay.publish' || type === 'outbox.publish') return {type: type + '.result', id, ok: false, error};
  if (type.startsWith('lists.')) return {type:type+'.result',id,ok:false,error};
  if (type.startsWith('cvm.')) return {type:type+'.result', id, error:error === 'quota-exceeded' ? 'policy denied' : 'invalid request'};
  switch (type) {
    case 'link.open': return linkDenied(id, error);
    case 'notify.permission.request': return {type:'notify.permission.result', id, granted:false};
    case 'config.get': return {type:'config.schemaError', code:'invalid-schema', error};
    case 'config.registerSchema': return {type:type+'.result', id, ok:false, code:'invalid-schema', error};
    case 'intent.invoke': return {type:type+'.result', id, result:{ok:false, handled:false, error}};
    case 'intent.handlers': return {type:type+'.result', id, handlers:[], error};
    case 'inc.channel.list': return {type:type+'.result', id, channels:[], error};
    case 'keys.registerAction': {
      const action = (value as {action?: {id?:unknown}}).action?.id;
      const actionId = typeof action === 'string' && /^[A-Za-z0-9_.:/-]{1,96}$/.test(action) ? action : '';
      return {type:type+'.result', id, actionId, error};
    }
    default: return {type:type+'.result', id, error};
  }
}
export function validEnvelope(value: unknown): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const message = value as Record<string, unknown>;
  const keys = Object.keys(message);
  if (typeof message.type === 'string' && message.type.startsWith('common.')) {try {parseCommonRequest(value); return true;} catch {return false;}}
  if (typeof message.type === 'string' && message.type.startsWith('config.')) {try {parseConfigMessage(value); return true;} catch {return false;}}
  if (typeof message.type === 'string' && message.type.startsWith('notify.')) {try {parseNotifyMessage(value); return true;} catch {return false;}}
  if (typeof message.type === 'string' && (message.type.startsWith('intent.') || message.type.startsWith('inc.'))) { try { parseRoutingMessage(value); return true; } catch { return false; } }
  if (listHeader(value)) { try { return new TextEncoder().encode(JSON.stringify(value)).length <= 4096; } catch {return false;} }
  if (message.type === 'identity.getList') {
    try { parseCapabilityRequest(value); return true; } catch { return false; }
  }
  if (message.type === 'link.open') return linkRequestId(value) !== null;
  if (typeof message.type === 'string' && message.type.startsWith('upload.')) {
    try { parseUploadRequest(value); return true; } catch { return false; }
  }
  if(message.type==='outbox.subscribe'||message.type==='outbox.close'){try{if(message.type==='outbox.subscribe')parseOutboxSubscribe(value);else parseOutboxClose(value);return true;}catch{return false;}}
  if(message.type==='relay.subscribe'||message.type==='relay.close') {
    try {if(message.type==='relay.subscribe')parseRelaySubscribe(value);else parseRelayClose(value);return true;}catch{return false;}
  }
  if (message.type === 'shell.ready') return keys.length === 1;
  if (typeof message.type === 'string' && privilegedRequests.has(message.type)) {
    try {
      if (message.type === 'outbox.publish') captureOutboxPublishOptions(message);
      return typeof message.id === 'string' && message.id.length > 0 && message.id.length <= 128
      && new TextEncoder().encode(JSON.stringify(value)).length <= 2 * 1024 * 1024; }
    catch { return false; }
  }
  if (message.type === 'relay.publish') {
    if (keys.length !== 3 || !keys.includes('id') || !keys.includes('event') ||
        typeof message.id !== 'string' || message.id.length === 0 || message.id.length > 128) return false;
    const event = message.event;
    if (!event || typeof event !== 'object' || Array.isArray(event)) return false;
    const eventKeys = Object.keys(event);
    if (eventKeys.length !== 4 || !['kind', 'content', 'tags', 'created_at'].every(key => eventKeys.includes(key))) return false;
    const template = event as Record<string, unknown>;
    if (typeof template.kind !== 'number' || !Number.isSafeInteger(template.kind) || template.kind < 0 || template.kind > 65535 ||
        typeof template.created_at !== 'number' || !Number.isSafeInteger(template.created_at) || template.created_at < 0 ||
        typeof template.content !== 'string' || !Array.isArray(template.tags)) return false;
    try { return new TextEncoder().encode(JSON.stringify(value)).length <= 2 * 1024 * 1024; }
    catch { return false; }
  }
  return message.type === 'theme.get' && keys.length === 2
    && typeof message.id === 'string' && message.id.length > 0 && message.id.length <= 128
    && keys.every(key => key === 'type' || key === 'id');
}

export function rejectEnvelope(event: Pick<MessageEvent, 'data'>, source: Pick<Window, 'postMessage'>, domains: readonly string[], account?: string): void {
  if (domains.includes('common')) {
    const reply = commonFailure(event.data);
    if (reply) {source.postMessage(reply,'*');return;}
  }
  if (domains.includes('relay') && event.data?.type === 'relay.publish') {
    const id = event.data.id;
    if (typeof id === 'string' && id.length > 0 && id.length <= 128 &&
      new TextEncoder().encode(id).length <= 128) {
      source.postMessage({type: 'relay.publish.result', id, ok: false, error: 'Invalid event template.'}, '*');
    }
    return;
  }
  const type = event.data?.type;
  if (domains.includes('upload') && (type === 'upload.info' || type === 'upload.upload' || type === 'upload.status')) {
    let id: string;
    try { id = text(event.data.id, UPLOAD_LIMITS.idBytes); } catch { return; }
    try { parseUploadRequest(event.data); } catch (error) {
      source.postMessage({type: type + '.result', id, error: error instanceof UploadError ? error.code : 'invalid request'}, '*');
    }
    return;
  }
  // A denied subscribe acquires no Kehto/native authority. Reply only to the captured
  // registered frame with an independently validated caller correlation identifier.
  if ((event.data?.type === 'relay.subscribe' && domains.includes('relay')) ||
      (event.data?.type === 'outbox.subscribe' && domains.includes('outbox'))) {
    try {
      const outbox=event.data.type==='outbox.subscribe';
      const denied = outbox?parseOutboxClose({type:'outbox.close',id:event.data.id,subId:event.data.subId}):parseRelayClose({type:'relay.close',id:event.data.id,subId:event.data.subId});
      source.postMessage({type:outbox?'outbox.closed':'relay.closed',subId:denied.subId,reason:'invalid or unsupported relay subscription'}, '*');
    } catch { /* An invalid correlation identifier has no SDK recipient. */ }
    return;
  }
  const reply = quotaReply(event.data, domains, 'invalid-request', account);
  if (reply) source.postMessage(reply, '*');
}
