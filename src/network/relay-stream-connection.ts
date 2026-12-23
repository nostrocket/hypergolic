import type { LinkTiming, StreamCounters } from './relay-diagnostics.ts';
import type { FeedNotices } from './feed-notices.ts';
import type { streamHistory } from './stream-history.ts';
import { directRecipient } from '../relay/direct-contract.ts';
import { encryptedEvent } from '../security/encrypted-event.ts';
import { OUTBOX_LIST_LIMITS } from '../outbox/relay-list.ts';
import { parsePublishedRelayMessage } from '../napplets/published-relay-wire.ts';
import { normalizeRelayUrl } from './relay-settings.ts';
import { captureQueryEvent, queryMatches, verifyCapturedSignature } from './relay-query-contract.ts';
import { utf8Bytes } from '../storage/codec.ts';
import { RelaySubscriptionError, SUBSCRIPTION_LIMITS,
  type RelaySubscribeRequest, type RelaySubscriptionMessage } from './relay-subscription-contract.ts';

/** Process-owned native socket adapter. Never supplied to guest code or WebView props. */
export interface NativeRelayStreamPort {
  newInstanceId():string;
  open(operationId:string,url:string,request:string,subscriptionId:string,
    frame:(text:string)=>void,failed:()=>void,authorityToken?:string):()=>void;
}
export type Emit=(message:RelaySubscriptionMessage)=>boolean|'paused';
export type Connection={id:string;sub:string;relay:string;stop:(()=>void)|null;retry:ReturnType<typeof setTimeout>|null;
  history:ReturnType<typeof streamHistory>;retryAt:number|null;blocked:boolean;
  handshake:ReturnType<typeof setTimeout>|null;timing:LinkTiming;liveSince:number;revision:number;attempts:number;state:'opening'|'eose'|'failed';windowStart:number;frames:number};
export type Subscription={
  counters:StreamCounters;
  notice?:()=>void;initialStarted?:number;remaining?:number;restartUntil?:number;refreshPlan?:()=>void;wasLive:boolean;
  request:RelaySubscribeRequest;emit:Emit;connections:Connection[];ids:Set<string>;refused:Set<string>;ended:boolean;eose:boolean;epoch:number;authorityToken:string|undefined;planned:boolean;legacy:boolean;backfillLimit:number;backfill:number;initialTimeoutMs:number;initialTimer:ReturnType<typeof setTimeout>|null};

export type SessionProcess={notices?:FeedNotices;readonly foreground:boolean;pause:()=>void;total:number;port:NativeRelayStreamPort;newId:()=>string;
  destinations:()=>readonly string[];domain:'relay'|'outbox';now:()=>number;random:()=>number;retryMs:readonly number[];
  sessions:Map<string,{pause:(path:boolean)=>void;resume:(stagger:boolean)=>void;revoke:()=>void}>};
type SessionCallbacks={gap:(subscription:Subscription)=>void;active:()=>void;refuse:(reason:string)=>void;emit:(subscription:Subscription,message:RelaySubscriptionMessage)=>boolean;eose:(subscription:Subscription)=>void};
function receiveFrame(process:SessionProcess,callbacks:SessionCallbacks,subscription:Subscription,connection:Connection,text:string):void {
  callbacks.active();
  const clock=process.now();if(!Number.isFinite(clock)||clock<connection.windowStart)throw new RelaySubscriptionError();
  if(clock-connection.windowStart>=1000){connection.frames=0;connection.windowStart=clock;}
  if(++connection.frames>SUBSCRIPTION_LIMITS.framesPerSecond||typeof text!=='string'||utf8Bytes(text)>66*1024)throw new RelaySubscriptionError('relay stream limit');
  const message=parsePublishedRelayMessage(text,connection.sub);
  if(message.type==='event') {
    const filters=subscription.request.filters;
    const live=connection.state==='eose';
    const event=captureQueryEvent(message.event,filters,live||subscription.planned?'live':'stored');
    // The checked hash covers every delivered field except the signature, and
    // only delivered events are remembered. A repeat is therefore already verified.
    const duplicate=subscription.ids.has(event.id);
    if(!duplicate)verifyCapturedSignature(event);
    // Outbox silently discards excess history. A live-only filter cannot borrow
    // a sibling filter's history allowance during a reconnect.
    if(subscription.planned&&!live&&!filters.some(filter=>queryMatches(event,filter)))return;
    if (subscription.request.direct) {
      try { directRecipient(event); } catch { return; }
    } else if (encryptedEvent(event.kind, event.content)) return;
    connection.timing.answer(clock);
    const commit=connection.history.prepare(event,live,duplicate);
    if(!commit)return;
    if(duplicate){commit();return;}
    if(subscription.legacy&&connection.state!=='eose'&&subscription.backfill>=32)throw new RelaySubscriptionError('legacy history limit');
    if(subscription.planned&&!live&&subscription.backfill>=subscription.backfillLimit){connection.history.truncate();return;}
    subscription.ids.add(event.id);
    const markLive = !subscription.planned && live && filters.some(filter => filter.limit === 0);
    const result = Object.freeze({event,...(subscription.planned?{sidecar:Object.freeze({relayHints:Object.freeze([connection.relay])})}:{})});
    const push: RelaySubscriptionMessage = Object.freeze({type:'relay.event',subId:subscription.request.subId,result,...(markLive?{live:true as const}:{})});
    if(!callbacks.emit(subscription,push)){subscription.ids.delete(event.id);return;}
    commit();
    if(subscription.ids.size>SUBSCRIPTION_LIMITS.dedupe)subscription.ids.delete(subscription.ids.values().next().value!);
    if((subscription.planned||subscription.legacy)&&!live)subscription.backfill++;
  }else if(message.type==='eose'&&connection.state!=='eose'){
    if(connection.handshake!==null)clearTimeout(connection.handshake);
    connection.handshake=null;
    connection.timing.answer(clock);connection.state='eose';connection.liveSince=clock;
    subscription.wasLive=true;
    if(connection.history.complete())callbacks.gap(subscription);
    callbacks.eose(subscription);
  }else if(message.type==='closed'){
    // Never expose the untrusted free-text reason or answer an AUTH challenge.
    const reason=message.reason.startsWith('auth-required:')?'relay authentication required':
      message.reason.startsWith('rate-limited:')?'relay rate limited':
      message.reason.startsWith('invalid:')?'relay rejected request':'relay subscription refused';
    callbacks.refuse(reason);
  }
}
export type LegacyAuthority=Readonly<{relays:readonly string[];isTokenActive(token:string):boolean}>;
export function stopConnection(connection:Connection) {
  if(connection.handshake!==null){clearTimeout(connection.handshake);connection.handshake=null;}
  connection.timing.stop();
  connection.revision++;
  if(connection.retry!==null){clearTimeout(connection.retry);connection.retry=null;}
  const stop=connection.stop;connection.stop=null;
  try{stop?.();}catch{/* Delivery revision is already invalidated. */}
}
export function initialDeadline(subscription:Subscription,process:SessionProcess,
  eose:(subscription:Subscription)=>void,timeout:(subscription:Subscription)=>void) {
  if(subscription.eose||subscription.ended||subscription.restartUntil!==undefined||!process.foreground)return;
  if(subscription.initialTimer!==null)clearTimeout(subscription.initialTimer);
  const epoch=subscription.epoch;
  subscription.initialStarted=process.now();
  subscription.initialTimer=setTimeout(()=> {
    if(subscription.epoch!==epoch)return;
    subscription.initialTimer=null;
    if(subscription.ended||!process.foreground)return;
    for(const connection of subscription.connections)if(connection.state==='opening'){
      stopConnection(connection);
      connection.state='failed';
      connection.retryAt=null;
      connection.attempts=SUBSCRIPTION_LIMITS.retries;
    }
    if(subscription.connections.some(connection=>connection.state==='eose'))eose(subscription);else timeout(subscription);
  },Math.min(subscription.initialTimeoutMs,subscription.remaining??Infinity));
}
type ConnectorCallbacks=Omit<SessionCallbacks,'refuse'>&{interrupted:(subscription:Subscription)=>void;finish:(subscription:Subscription,reason?:string)=>void};
export function createConnector(process:SessionProcess,callbacks:ConnectorCallbacks,legacy?:LegacyAuthority) {
  const {port,newId,now,retryMs}=process;
  const {active,emit,eose,finish,gap,interrupted}=callbacks;
  function exhausted(subscription:Subscription) {
    return subscription.connections.every(c=>c.state==='failed'&&c.retry===null);
  }
  function quarantine(subscription:Subscription,connection:Connection,reason='invalid or excessive relay stream') {
    try{active();}catch{finish(subscription);return;}
    stopConnection(connection);connection.state='failed';connection.blocked=true;
    if(exhausted(subscription))finish(subscription,reason);
    else {if(subscription.wasLive)gap(subscription);eose(subscription);}
  }
  function connect(subscription:Subscription,connection:Connection) {
    if(subscription.ended||!process.foreground)return;
    try{active();if(legacy&&(!subscription.authorityToken||!legacy.isTokenActive(subscription.authorityToken)))throw new RelaySubscriptionError('legacy native token revoked');}catch{finish(subscription);return;}
    // The approved snapshot can shrink but a reconnect must never add routes.
    if(!subscription.planned) {
      let trusted=false;
      try { trusted=process.destinations().some(url=>normalizeRelayUrl(url)===connection.relay); } catch { /* fail closed */ }
      if(!trusted){quarantine(subscription,connection,'relay no longer selected');return;}
    }
    stopConnection(connection);connection.retryAt=null;connection.state='opening';connection.frames=0;connection.windowStart=now();
    connection.timing.open(connection.windowStart);
    const revision=connection.revision,epoch=subscription.epoch;
    const live=()=>!subscription.ended&&process.foreground&&subscription.epoch===epoch&&connection.revision===revision;
    function refuse(reason:string) {
      if(subscription.refused.size>=OUTBOX_LIST_LIMITS.relays){finish(subscription,reason);return;}
      subscription.refused.add(connection.relay);
      quarantine(subscription,connection,reason);
    }
    const fail=()=> {
      if(!live())return;
      // EOSE followed by an immediate disconnect must not buy unlimited retries.
      if(connection.state==='eose'&&now()-connection.liveSince>=30_000)connection.attempts=0;
      if(connection.state==='eose'&&subscription.connections.every(c=>c.retry===null&&c.state!=='opening')){
        // One bounded overlap window for this outage. Keep verified IDs across it.
        subscription.backfill=0;
      }
      connection.history.interrupt();
      stopConnection(connection);connection.state='failed';
      if(connection.attempts<SUBSCRIPTION_LIMITS.retries) {
        const ceiling=retryMs[connection.attempts++]!;
        const delay=Math.ceil(ceiling*(1+process.random())/2);
        connection.retryAt=now()+delay;
        const retryRevision=connection.revision;
        connection.retry=setTimeout(()=>{
          if(connection.revision!==retryRevision||subscription.epoch!==epoch)return;
          connection.retry=null;connect(subscription,connection);
        },delay);
      }
      if(exhausted(subscription))interrupted(subscription);
      else {
        if(connection.retry===null&&subscription.wasLive)gap(subscription);
        eose(subscription);
      }
    };
    try {
      connection.id=newId();connection.sub='s'+connection.id.replaceAll('-','');
      // The aggregate timer is already gone after EOSE. A replacement socket
      // can still silently stall while its siblings are receiving live events.
      if(subscription.eose)connection.handshake=setTimeout(fail,subscription.initialTimeoutMs);
      const handle=port.open(connection.id,connection.relay,JSON.stringify(['REQ',connection.sub,...subscription.request.filters]),connection.sub,text=> {
        if(!live())return;
        try {
          receiveFrame(process,{active,emit,eose,refuse,gap},subscription,connection,text);
        }catch{quarantine(subscription,connection);}
      },fail,subscription.authorityToken);
      if(live())connection.stop=handle;else try{handle();}catch{/* Synchronous callbacks may already revoke. */}
    }catch{fail();}
  }
  return connect;
}
