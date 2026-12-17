import type {NappletMessage, ServiceHandler} from '@kehto/runtime';
import {verifyEvent} from 'nostr-tools/pure';
import {memberList, MEMBER_LISTS} from '../../src/lists/public-members';
import {BOOKMARK_PREPARE, BOOKMARK_PUBLISH, BOOKMARK_SUPPORT, BOOKMARK_SUPPORT_REQUEST, isBookmarkMutation, parseBookmarkMutation} from '../../src/lists/bookmarks-contract';
import {APP_CURATION_LIST, isRecord, LIST_PREPARE, LIST_PUBLICATION_PREFIX, listHeader, recommendationMutation} from '../../src/lists/napplet-recommendations';
import type {createNativeClient} from './native-client';
import {normalizeRelayUrl} from '../../src/network/relay-settings';

function preparedEvent(value: Record<string, unknown>, request: Exclude<ReturnType<typeof recommendationMutation>,{error:string}>) {
  const event = value.event;
  if (value.status !== 'prepared' || Object.keys(value).length !== 3 || !isRecord(event) ||
      Object.keys(event).length !== 4 || event.kind !== 30267 ||
      !Number.isSafeInteger(event.created_at) || Number(event.created_at) < 0 || typeof event.content !== 'string' ||
      !Array.isArray(event.tags) || event.tags.length > 512 ||
      !event.tags.every(tag => Array.isArray(tag) && tag.length <= 256 && tag.every(field => typeof field === 'string'))) {
    throw Error('Invalid list preparation');
  }
  const serialized = JSON.stringify(event);
  if (serialized.length > 65_536 || new TextEncoder().encode(serialized).length > 65_536) throw Error('List is too large');
  const tags = event.tags as string[][];
  if (tags.filter(tag => tag[0] === 'd').length !== 1 || !tags.some(tag => tag.length === 2 && tag[0] === 'd' && tag[1] === 'napplets') ||
      request.items.some(item => tags.some(tag => tag[0] === 'a' && tag[1] === item.coordinate) !== (request.action === 'add'))) throw Error('Invalid list target');
  const relays = value.relays;
  if (!Array.isArray(relays) || !relays.length || relays.length > 16 ||
      !relays.every(relay => typeof relay === 'string' && relay.length <= 512) ||
      new Set(relays.map(normalizeRelayUrl)).size !== relays.length) throw Error('Invalid list destinations');
  return JSON.parse(serialized) as typeof event;
}

function mutationCounts(value: unknown, action: 'add' | 'remove', count: number) {
  if (!isRecord(value)) throw Error('Missing list mutation counts');
  const changed = value[action === 'add' ? 'added' : 'removed'];
  const {skipped} = value;
  if (typeof changed !== 'number' || typeof skipped !== 'number' || !Number.isSafeInteger(changed) || !Number.isSafeInteger(skipped) ||
      changed < 0 || skipped < 0 || changed + skipped !== count) throw Error('Invalid list mutation counts');
  return {[action === 'add' ? 'added' : 'removed']: changed, skipped};
}

async function mutateBookmarks(native: ReturnType<typeof createNativeClient>, message: Record<string, unknown>, live: () => boolean,
  reply: (fields: object) => void) {
  const mutation = parseBookmarkMutation(message);
  if ('error' in mutation) {reply({ok:false,error:mutation.error});return;}
  const id = crypto.randomUUID();
  let publishing = false;
  try {
    const preparation = await native.request({type:BOOKMARK_PREPARE,id,mutation:message} as NappletMessage,undefined,26_000);
    if (!live()) return;
    if (!isRecord(preparation)) throw Error('Missing bookmark preparation');
    if (typeof preparation.error === 'string') {reply({ok:false,error:preparation.error});return;}
    const {result} = preparation;
    if (!isRecord(result)) throw Error('Missing bookmark preparation');
    if (result.status === 'unchanged') {
      reply({ok:true,...mutationCounts(result.counts, mutation.action, mutation.items.length)});
      return;
    }
    if (result.status !== 'prepared' || !isRecord(result.event) || result.event.kind !== (mutation.members?.kind ?? 10003)) throw Error('Invalid bookmark preparation');
    const event = result.event;
    publishing = true;
    const receipt = await native.request({type:BOOKMARK_PUBLISH,id,event} as NappletMessage,undefined,660_000);
    if (!live()) return;
    if (!isRecord(receipt)) throw Error('Invalid bookmark receipt');
    if (receipt.ok === false && typeof receipt.error === 'string') {
      const error = receipt.error === 'approval denied' ? 'user-denied' : receipt.error === 'publication result unknown' ? 'publication-result-unknown' : receipt.error;
      reply({ok:false,error});return;
    }
    const signed = receipt.event;
    if (receipt.ok !== true || !isRecord(signed) || receipt.eventId !== signed.id || signed.pubkey !== result.account ||
        signed.kind !== event.kind || signed.created_at !== event.created_at || signed.content !== event.content ||
        JSON.stringify(signed.tags) !== JSON.stringify(event.tags) || !verifyEvent(signed as never)) throw Error('Unconfirmed bookmark mutation');
    reply({ok:true,eventId:signed.id,...mutationCounts(receipt.counts, mutation.action, mutation.items.length)});
  } catch {
    reply({ok:false,error:publishing ? 'publication-result-unknown' : 'list-unavailable'});
  }
}

export function createListsAdapter(native: ReturnType<typeof createNativeClient>, captureRecipient: () => () => boolean, identity = false): ServiceHandler {
  let pending = false;
  return {descriptor: {name:'lists',version:'1.0.0'}, handleMessage(_window, message, send) {
    const header = listHeader(message);
    if (!header || !isRecord(message)) return;
    const live = captureRecipient();
    const reply = (fields: object) => {
      if (live()) send({type:header.type + '.result', id:header.id, ...fields} as NappletMessage);
    };
    if (message.type === 'lists.supported') {
      if (!identity) {reply({lists:[APP_CURATION_LIST]});return;}
      void native.request({type:BOOKMARK_SUPPORT_REQUEST,id:crypto.randomUUID()} as NappletMessage)
        .then(response => reply({lists:isRecord(response) && response.supported === true
          ? [APP_CURATION_LIST, BOOKMARK_SUPPORT, ...MEMBER_LISTS] : [APP_CURATION_LIST]}))
        .catch(() => reply({lists:[APP_CURATION_LIST]}));
      return;
    }
    if (isBookmarkMutation(message)) {
      if (!identity) {reply({ok:false,error:memberList(message.list) ? 'unsupported-list' : 'private-items-unsupported'});return;}
      if (pending) {reply({ok:false,error:'list-unavailable'});return;}
      pending = true;
      void mutateBookmarks(native, message, live, reply).finally(() => {pending = false;});
      return;
    }
    const request = recommendationMutation(message);
    if ('error' in request) {
      reply({ok:false, error:request.error, ...(request.error === 'unsupported-list' ? {supported:[APP_CURATION_LIST],reason:'Check lists.supported() for available lists.'} : {})});
      return;
    }
    if (pending) { reply({ok:false,error:'list-unavailable'}); return; }
    pending = true;
    let publishing = false;
    void (async () => {
      const simpleAdd=request.action==='add' && request.items.length===1 && !request.metadata.length &&
        request.items[0]!.relay===undefined && request.items[0]!.label===undefined;
      const fields=simpleAdd?{coordinate:request.items[0]!.coordinate,create:request.create}:{mutation:message};
      const preparation = {type:LIST_PREPARE as string,id:crypto.randomUUID(),...fields};
      const work = await native.request(preparation as NappletMessage,undefined,26_000);
      if (!live()) return;
      if (isRecord(work) && work.error === 'unsupported') {reply({ok:false,error:'unsupported'});return;}
      const result = isRecord(work) ? work.result : undefined;
      if (!isRecord(result)) throw Error('Missing list preparation');
      if (result.status === 'already-recommended') {reply({ok:true,added:0,skipped:1});return;}
      if (result.status==='unchanged') {reply({ok:true,...mutationCounts(result.counts,request.action,request.items.length)});return;}
      if (result.status==='private-items-unsupported') {reply({ok:false,error:result.status});return;}
      if (result.status !== 'prepared') {reply({ok:false,error: result.status === 'missing' ? 'list-not-found' : 'list-unavailable'});return;}
      const {account, counts, ...planResult} = result;
      const summary=simpleAdd?{added:1,skipped:0}:mutationCounts(counts,request.action,request.items.length);
      const event = preparedEvent(planResult, request);
      publishing = true;
      const receipt = await native.request({type:'relay.publish',id:LIST_PUBLICATION_PREFIX + crypto.randomUUID(),event} as NappletMessage,undefined,660_000);
      if (!live()) return;
      if (!isRecord(receipt)) throw Error('Invalid publication receipt');
      if (receipt.ok === false && ['approval denied','user-denied','no relay accepted the event'].includes(String(receipt.error))) {
        reply({ok:false,error:receipt.error === 'no relay accepted the event' ? 'publish-failed' : 'user-denied'});return;
      }
      const signed = receipt.event;
      if (!isRecord(signed) || receipt.ok !== true || receipt.eventId !== signed.id || signed.pubkey !== account ||
          signed.kind !== event.kind || signed.created_at !== event.created_at || signed.content !== event.content ||
          JSON.stringify(signed.tags) !== JSON.stringify(event.tags) || !verifyEvent(signed as never)) throw Error('Unconfirmed list publication');
      reply({ok:true,eventId:signed.id,...summary});
    })().catch(() => reply({ok:false,error:publishing ? 'publication-result-unknown' : 'list-unavailable'}))
      .finally(() => { pending = false; });
  }};
}
