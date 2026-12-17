import {FOLLOW_FRAME_BYTES, FOLLOW_TAGS} from '../common/follow-bounds.ts';
import {isNeighborhoodAddress} from '../neighbor/address.ts';
import {deniedNappletPublication} from '../security/publication-policy.ts';
import {captureUnsignedEventTemplate, type UnsignedEventTemplate} from '../security/event-snapshot.ts';
import {normalizeRelayUrl} from '../network/relay-settings.ts';
import {publicKey, text, utf8Bytes} from '../storage/codec.ts';
import {OUTBOX_LIST_LIMITS} from './relay-list.ts';
import {outboxList, outboxRecord} from './query-contract.ts';

export class OutboxPublicationError extends Error {
  constructor(message = 'invalid publication') {super(message); this.name = 'OutboxPublicationError';}
}
// Native WSS frame limit.
export const OUTBOX_EVENT_FRAME_BYTES=8192;
export function assertOutboxEventFrameFits(event:UnsignedEventTemplate,user:string,profile?:'common-follow'):void{
  const follow = profile === 'common-follow' && event.kind === 3;
  if (follow && event.tags.length > FOLLOW_TAGS) throw new OutboxPublicationError('too many follow tags');
  const signed={kind:event.kind,content:event.content,tags:event.tags,created_at:event.created_at,id:'0'.repeat(64),pubkey:user,sig:'0'.repeat(128)};
  if(utf8Bytes(JSON.stringify(['EVENT',signed]))>(follow ? FOLLOW_FRAME_BYTES : OUTBOX_EVENT_FRAME_BYTES))throw new OutboxPublicationError('publication frame too large');
}
export type OutboxPublishRequest = Readonly<{type:'outbox.publish'; id:string; event:UnsignedEventTemplate;
  options:Readonly<{toOutbox:boolean; toInboxes:readonly string[]; relays:readonly string[]}>}>;
/** Validate the outer request before native handoff and before trusted planning. */
export function captureOutboxPublishOptions(value: Record<string, unknown>): Record<string, unknown> {
  if (value.type !== 'outbox.publish' || !Object.hasOwn(value, 'event') ||
      Object.keys(value).some(key => !['type', 'id', 'event', 'options'].includes(key))) throw new OutboxPublicationError();
  const options = Object.hasOwn(value, 'options') ? outboxRecord(value.options) : {};
  if (Object.keys(options).some(key => !['toOutbox', 'toInboxes', 'relays'].includes(key)) ||
      Object.hasOwn(options, 'toOutbox') && typeof options.toOutbox !== 'boolean') throw new OutboxPublicationError();
  return options;
}

/** The selected identity is an app-owned input, never a guest option. */
export function parseOutboxPublish(input:unknown, user:string, allowNeighbor = false, profile?:'common-follow'):OutboxPublishRequest {
  try {
    const value=outboxRecord(input);
    const options = captureOutboxPublishOptions(value);
    const event=captureUnsignedEventTemplate(value.event,user);assertOutboxEventFrameFits(event,user,profile);
    if(deniedNappletPublication(event.kind, event.content))throw new OutboxPublicationError('policy denied');
    const relays = options.relays;
    const privateOnly = allowNeighbor && options.toOutbox === false && Array.isArray(relays) && relays.length === 1 &&
      isNeighborhoodAddress(relays[0]) && (!Object.hasOwn(options,'toInboxes') || Array.isArray(options.toInboxes) && options.toInboxes.length === 0);
    if (privateOnly && JSON.stringify(event).includes('neighborhood:')) throw new OutboxPublicationError('private address in event');
    return Object.freeze({type:'outbox.publish',id:text(value.id,128),event,
      options:Object.freeze({toOutbox:options.toOutbox!==false,
        toInboxes:Object.hasOwn(options,'toInboxes') ? outboxList(options.toInboxes,OUTBOX_LIST_LIMITS.authors,publicKey) : Object.freeze([]),
        relays:privateOnly ? Object.freeze([relays[0] as string]) : Object.hasOwn(options,'relays') ? outboxList(options.relays,OUTBOX_LIST_LIMITS.relays,normalizeRelayUrl) : Object.freeze([])})});
  } catch(error) {if(error instanceof OutboxPublicationError)throw error;throw new OutboxPublicationError();}
}
export function outboxPublishFailure(input:unknown,error:string):Readonly<{type:'outbox.publish.result';id:string;ok:false;error:string}>|null {
  try {const value=outboxRecord(input);if(value.type!=='outbox.publish')return null;return Object.freeze({type:'outbox.publish.result',id:text(value.id,128),ok:false,error});}
  catch {return null;}
}
