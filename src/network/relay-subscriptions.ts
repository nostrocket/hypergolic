import {relayAvailability} from './relay-stream-lifecycle.ts';
import {directRecipientFilters} from '../relay/direct-receive.ts';
import {directRecipient} from '../relay/direct-contract.ts';
import {encryptedEvent} from '../security/encrypted-event.ts';
import {RequestHistory} from '../runtime/request-history.ts';
import {captureLegacyReadOnly} from '../napplets/legacy-read-only.ts';
import { OUTBOX_LIST_LIMITS } from '../outbox/relay-list.ts';
import { parsePublishedRelayMessage } from '../napplets/published-relay-wire.ts';
import { normalizeRelayUrl, MAX_RELAYS_PER_ROLE } from './relay-settings.ts';
import { queryMatches, verifyQueryEvent } from './relay-query-contract.ts';
import { utf8Bytes } from '../storage/codec.ts';
import { decodeNativeRegistration, type NativeRegistration } from '../runtime/capability-protocol.ts';
import { parseRelaySubscribe, parseRelayClose, RelaySubscriptionError, SUBSCRIPTION_LIMITS,
  type RelaySubscribeRequest, type RelaySubscriptionMessage } from './relay-subscription-contract.ts';

/** Process-owned native socket adapter. Never supplied to guest code or WebView props. */
export interface NativeRelayStreamPort {
  newInstanceId():string;
  open(operationId:string,url:string,request:string,subscriptionId:string,
    frame:(text:string)=>void,failed:()=>void,authorityToken?:string):()=>void;
}
export interface RelaySubscriptionOwner {readonly registration:NativeRegistration;assertActive():void;}
type Emit=(message:RelaySubscriptionMessage)=>boolean|'paused';
type Connection={id:string;sub:string;relay:string;stop:(()=>void)|null;retry:ReturnType<typeof setTimeout>|null;
  received:boolean;liveSince:number;revision:number;attempts:number;state:'opening'|'eose'|'failed';windowStart:number;frames:number};
type Subscription={request:RelaySubscribeRequest;emit:Emit;connections:Connection[];ids:Set<string>;refused:Set<string>;ended:boolean;eose:boolean;epoch:number;authorityToken:string|undefined;planned:boolean;legacy:boolean;backfillLimit:number;backfill:number;initialTimeoutMs:number;initialTimer:ReturnType<typeof setTimeout>|null};
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

type SessionProcess={readonly foreground:boolean;pause:()=>void;total:number;port:NativeRelayStreamPort;newId:()=>string;
  destinations:()=>readonly string[];domain:'relay'|'outbox';now:()=>number;random:()=>number;retryMs:readonly number[];
  sessions:Map<string,{pause:()=>void;resume:(stagger:boolean)=>void;revoke:()=>void}>};
type SessionCallbacks={active:()=>void;refuse:(reason:string)=>void;emit:(subscription:Subscription,message:RelaySubscriptionMessage)=>boolean;eose:(subscription:Subscription)=>void};
function receiveFrame(process:SessionProcess,callbacks:SessionCallbacks,subscription:Subscription,connection:Connection,text:string):void {
  callbacks.active();
  const clock=process.now();if(!Number.isFinite(clock)||clock<connection.windowStart)throw new RelaySubscriptionError();
  if(clock-connection.windowStart>=1000){connection.frames=0;connection.windowStart=clock;}
  if(++connection.frames>SUBSCRIPTION_LIMITS.framesPerSecond||typeof text!=='string'||utf8Bytes(text)>66*1024)throw new RelaySubscriptionError('relay stream limit');
  const message=parsePublishedRelayMessage(text,connection.sub);
  if(message.type==='event') {
    const filters=subscription.request.filters;
    const live=connection.state==='eose';
    const event=verifyQueryEvent(message.event,filters,live||subscription.planned?'live':'stored');
    // Outbox silently discards excess history. A live-only filter cannot borrow
    // a sibling filter's history allowance during a reconnect.
    if(subscription.planned&&!live&&!filters.some(filter=>queryMatches(event,filter)))return;
    if (subscription.request.direct) {
      try { directRecipient(event); } catch { return; }
    } else if (encryptedEvent(event.kind, event.content)) return;
    connection.received=true;
    if(subscription.ids.has(event.id))return;
    if(subscription.legacy&&connection.state!=='eose'&&subscription.backfill>=32)throw new RelaySubscriptionError('legacy history limit');
    if(subscription.planned&&connection.state!=='eose'&&subscription.backfill>=subscription.backfillLimit)return;
    subscription.ids.add(event.id);
    if(subscription.ids.size>SUBSCRIPTION_LIMITS.dedupe)subscription.ids.delete(subscription.ids.values().next().value!);
    if((subscription.planned||subscription.legacy)&&connection.state!=='eose')subscription.backfill++;
    const markLive = !subscription.planned && live && filters.some(filter => filter.limit === 0);
    const result = Object.freeze({event,...(subscription.planned?{sidecar:Object.freeze({relayHints:Object.freeze([connection.relay])})}:{})});
    const push: RelaySubscriptionMessage = Object.freeze({type:'relay.event',subId:subscription.request.subId,result,...(markLive?{live:true as const}:{})});
    if(!callbacks.emit(subscription,push))subscription.ids.delete(event.id);
  }else if(message.type==='eose'&&connection.state!=='eose'){
    connection.received=true;connection.state='eose';connection.liveSince=clock;callbacks.eose(subscription);
  }else if(message.type==='closed'){
    // Never expose the untrusted free-text reason or answer an AUTH challenge.
    const reason=message.reason.startsWith('auth-required:')?'relay authentication required':
      message.reason.startsWith('rate-limited:')?'relay rate limited':
      message.reason.startsWith('invalid:')?'relay rejected request':'relay subscription refused';
    callbacks.refuse(reason);
  }
}
type LegacyAuthority=Readonly<{relays:readonly string[];isTokenActive(token:string):boolean}>;
function stopConnection(connection:Connection) {
  connection.received = false;
  connection.revision++;
  if(connection.retry!==null){clearTimeout(connection.retry);connection.retry=null;}
  const stop=connection.stop;connection.stop=null;
  try{stop?.();}catch{/* Delivery revision is already invalidated. */}
}
function initialDeadline(subscription:Subscription,process:SessionProcess,
  eose:(subscription:Subscription)=>void,finish:(subscription:Subscription,reason:string)=>void) {
  if(subscription.eose||subscription.ended)return;
  if(subscription.initialTimer!==null)clearTimeout(subscription.initialTimer);
  const epoch=subscription.epoch;
  subscription.initialTimer=setTimeout(()=> {
    if(subscription.epoch!==epoch)return;
    subscription.initialTimer=null;
    if(subscription.ended||!process.foreground)return;
    for(const connection of subscription.connections)if(connection.state==='opening'){
      stopConnection(connection);
      connection.state='failed';
      connection.attempts=SUBSCRIPTION_LIMITS.retries;
    }
    if(subscription.connections.some(connection=>connection.state==='eose'))eose(subscription);else finish(subscription,'relay timeout');
  },subscription.initialTimeoutMs);
}
type ConnectorCallbacks=Omit<SessionCallbacks,'refuse'>&{finish:(subscription:Subscription,reason?:string)=>void};
function createConnector(process:SessionProcess,callbacks:ConnectorCallbacks,legacy?:LegacyAuthority) {
  const {port,newId,now,retryMs}=process;
  const {active,emit,eose,finish}=callbacks;
  function exhausted(subscription:Subscription) {
    return subscription.connections.every(c=>c.state==='failed'&&c.retry===null);
  }
  function quarantine(subscription:Subscription,connection:Connection,reason='invalid or excessive relay stream') {
    try{active();}catch{finish(subscription);return;}
    stopConnection(connection);connection.state='failed';connection.attempts=SUBSCRIPTION_LIMITS.retries;
    if(exhausted(subscription))finish(subscription,reason);
    else eose(subscription);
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
    stopConnection(connection);connection.state='opening';connection.frames=0;connection.windowStart=now();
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
      stopConnection(connection);connection.state='failed';
      if(connection.attempts<SUBSCRIPTION_LIMITS.retries) {
        const ceiling=retryMs[connection.attempts++]!;
        const delay=Math.ceil(ceiling*(1+process.random())/2);
        const retryRevision=connection.revision;
        connection.retry=setTimeout(()=>{
          if(connection.revision!==retryRevision||subscription.epoch!==epoch)return;
          connection.retry=null;connect(subscription,connection);
        },delay);
      }
      if(exhausted(subscription))finish(subscription,'relay connection failed');
      else eose(subscription);
    };
    try {
      connection.id=newId();connection.sub='s'+connection.id.replaceAll('-','');
      const handle=port.open(connection.id,connection.relay,JSON.stringify(['REQ',connection.sub,...subscription.request.filters]),connection.sub,text=> {
        if(!live())return;
        try {
          receiveFrame(process,{active,emit,eose,refuse},subscription,connection,text);
        }catch{quarantine(subscription,connection);}
      },fail,subscription.authorityToken);
      if(live())connection.stop=handle;else try{handle();}catch{/* Synchronous callbacks may already revoke. */}
    }catch{fail();}
  }
  return connect;
}

function createSession(owner:RelaySubscriptionOwner,registration:NativeRegistration,process:SessionProcess,legacy?:LegacyAuthority) {
  const {sessions}=process;
      let revoked=false;
      const subscriptions=new Map<string,Subscription>(),callerIds=new RequestHistory(SUBSCRIPTION_LIMITS.callerIds);
      const active=()=>{if(revoked)throw new RelaySubscriptionError('relay owner revoked');owner.assertActive();};
      function finish(subscription:Subscription,reason?:string) {
        if(subscription.ended)return;
        subscription.ended=true;subscription.epoch++;if(subscription.initialTimer!==null)clearTimeout(subscription.initialTimer);subscription.initialTimer=null;subscriptions.delete(subscription.request.subId);process.total--;
        subscription.connections.forEach(stopConnection);
        if(reason!==undefined&&process.foreground)try{active();subscription.emit(Object.freeze({type:'relay.closed',subId:subscription.request.subId,reason}));}catch{/* Revoked owners receive no lifecycle push. */}
      }
      function emit(subscription:Subscription,message:RelaySubscriptionMessage):boolean {
        if(subscription.ended||!process.foreground)return false;
        try{active();const delivered=subscription.emit(message);
          if(delivered==='paused'){process.pause();return false;}
          if(!delivered)throw new RelaySubscriptionError();return true;}
        catch{finish(subscription);return false;}
      }
      function eose(subscription:Subscription) {
        if(!subscription.eose&&subscription.connections.some(c=>c.state==='eose')&&subscription.connections.every(c=>c.state!=='opening')) {
          subscription.eose=true;if(subscription.initialTimer!==null)clearTimeout(subscription.initialTimer);subscription.initialTimer=null;emit(subscription,Object.freeze({type:'relay.eose',subId:subscription.request.subId}));
        }
      }
      const connect=createConnector(process,{active,emit,eose,finish},legacy);
      const deadline=(subscription:Subscription)=>initialDeadline(subscription,process,eose,finish);
      function resume(stagger:boolean) {
        try{active();}catch{revoke();return;}
        for(const subscription of Array.from(subscriptions.values())) {
          if(subscription.planned)continue; // Outbox starts each connection after refreshing its routes.
          subscription.epoch++;subscription.eose=false;subscription.backfill=0;
          const epoch=subscription.epoch;
          const eligible=subscription.connections.filter(c=>!subscription.refused.has(c.relay));
          for(const connection of eligible){connection.attempts=0;connection.state='opening';}
          for(const connection of eligible){
            if(!stagger)connect(subscription,connection);
            else connection.retry=setTimeout(()=>{
              if(subscription.epoch!==epoch)return;
              connection.retry=null;
              connect(subscription,connection);
            },50+Math.floor(process.random()*250));
          }
          deadline(subscription);
        }
      }
      function pause() {for(const subscription of subscriptions.values()){subscription.epoch++;if(subscription.initialTimer!==null)clearTimeout(subscription.initialTimer);subscription.initialTimer=null;subscription.connections.forEach(stopConnection);}}
      function revoke() {
        if(revoked)return;
        revoked=true;for(const subscription of Array.from(subscriptions.values()))finish(subscription);sessions.delete(registration.generation);
      }
      sessions.set(registration.generation,{pause,resume,revoke});
      return sessionCommands({process,registration,subscriptions,callerIds,active,connect,deadline,finish,revoke,stopConnection,legacy});
}
type CommandScope={legacy?:LegacyAuthority;registration:NativeRegistration;process:SessionProcess;subscriptions:Map<string,Subscription>;callerIds:RequestHistory;
  active:()=>void;connect:(subscription:Subscription,connection:Connection)=>void;deadline:(subscription:Subscription)=>void;
  finish:(subscription:Subscription,reason?:string)=>void;revoke:()=>void;stopConnection:(connection:Connection)=>void};
function sessionCommands(scope:CommandScope) {
  const {process,registration,subscriptions,callerIds,active,connect,deadline,finish,revoke,stopConnection}=scope;
  const destinations=process.destinations;
      function connections(relays:readonly string[]):Connection[] {return relays.map(relay=>({id:'',sub:'',relay,stop:null,retry:null,received:false,liveSince:0,revision:0,attempts:0,state:'opening',windowStart:0,frames:0}));}
      function plannedRelays(input:readonly string[]):readonly string[] {
        if(!Array.isArray(input)||input.length<1||input.length>OUTBOX_LIST_LIMITS.relays)throw new RelaySubscriptionError('relay plan limit');
        const selected=input.map(normalizeRelayUrl);
        if(new Set(selected).size!==selected.length)throw new RelaySubscriptionError('relay plan duplicate');
        return selected;
      }
      function subscribe(input:unknown,send:Emit,authorityToken?:string,plan?:Readonly<{relays:readonly string[];limit:number;timeoutMs:number}>, direct = false) {
        active();
        if ((plan ? 'outbox' : 'relay') !== process.domain) throw new RelaySubscriptionError('relay plan denied');
        let request=parseRelaySubscribe(input, process.domain, direct);
        if (direct) {
          if (!request.direct || scope.legacy || registration.fixture !== 'published' || !authorityToken) {
            throw new RelaySubscriptionError('direct-message recipient denied');
          }
          request = Object.freeze({...request, filters:directRecipientFilters(request.filters,registration.user)});
        }
        if(scope.legacy&&(plan!==undefined||!authorityToken||!scope.legacy.isTokenActive(authorityToken)||request.relay===undefined||!scope.legacy.relays.includes(request.relay)))throw new RelaySubscriptionError('legacy native read authority denied');
        const mixed = plan !== undefined || Array.from(subscriptions.values()).some(subscription => subscription.planned);
        const sessionLimit = mixed ? SUBSCRIPTION_LIMITS.session : SUBSCRIPTION_LIMITS.rawSession;
        if(subscriptions.size>=sessionLimit||process.total>=SUBSCRIPTION_LIMITS.process)throw new RelaySubscriptionError('relay subscription limit or reused ID');
        let selected:readonly string[];
        if(plan) {
          if(request.relay!==undefined||!Number.isSafeInteger(plan.limit)||plan.limit<0||plan.limit>32||!Number.isSafeInteger(plan.timeoutMs)||plan.timeoutMs<1||plan.timeoutMs>15000)throw new RelaySubscriptionError('relay plan denied');
          selected=plannedRelays(plan.relays);
          request=Object.freeze({...request,filters:Object.freeze(request.filters.map(filter=>Object.freeze({...filter,limit:Math.min(filter.limit as number,plan.limit)})))});
        } else {
          const configured=destinations();
          if(!Array.isArray(configured)||configured.length<1||configured.length>MAX_RELAYS_PER_ROLE)throw new RelaySubscriptionError();
          const relays=configured.map(normalizeRelayUrl);
          if(new Set(relays).size!==relays.length||request.relay!==undefined&&!relays.includes(request.relay))throw new RelaySubscriptionError('relay destination denied');
          selected=request.relay===undefined?relays.slice(0,SUBSCRIPTION_LIMITS.relays):[request.relay];
        }
        const subscription:Subscription={request,emit:send,connections:connections(selected),ids:new Set(),refused:new Set(),ended:false,eose:false,epoch:0,authorityToken,planned:!!plan,legacy:!!scope.legacy,backfillLimit:plan?.limit??32,backfill:0,initialTimeoutMs:plan?.timeoutMs??15000,initialTimer:null};
        if(callerIds.claim(request.subId))throw new RelaySubscriptionError('relay subscription limit or reused ID');
        subscriptions.set(request.subId,subscription);process.total++;
        if(process.foreground){subscription.connections.forEach(connection=>connect(subscription,connection));deadline(subscription);}
      }
      return Object.freeze({
        subscribe,
        relayStatus() {
          active();
          const rows = new Map<string,{url:string; read:boolean; write:boolean; connected:boolean; health:'ok'|'unknown'|'degraded'}>();
          for (const sub of subscriptions.values()) {
            if (!sub.request.relay || sub.legacy || sub.planned) continue;
            for (const link of sub.connections) {
              const connected = process.foreground && link.received;
              const previous = rows.get(link.relay);
              if (previous?.connected) continue;
              rows.set(link.relay,{url:link.relay,read:true,write:false,connected,
                health:connected ? 'ok' : link.state === 'failed' ? 'degraded' : 'unknown'});
            }
          }
          return [...rows.values()];
        },
        subscribeDirect(input: unknown, send: Emit, authorityToken: string) { subscribe(input,send,authorityToken,undefined,true); },
        /** App-only immutable Outbox routes. Legacy relay.subscribe retains its two-relay profile. */
        subscribePlanned(input:unknown,send:Emit,authorityToken:string,relays:readonly string[],limit:number,timeoutMs=15000) {subscribe(input,send,authorityToken,{relays,limit,timeoutMs});},
        replan(subId:string,relays:readonly string[],timeoutMs:number) {
          active();const selected=plannedRelays(relays),subscription=subscriptions.get(subId);
          if(!subscription||!subscription.planned||!Number.isSafeInteger(timeoutMs)||timeoutMs<1||timeoutMs>15000)throw new RelaySubscriptionError('relay plan unavailable');
          subscription.initialTimeoutMs=timeoutMs;
          subscription.epoch++;subscription.eose=false;subscription.backfill=0;
          subscription.connections.forEach(stopConnection);
          subscription.connections=connections(selected.filter(relay=>!subscription.refused.has(relay)));
          if(!subscription.connections.length){finish(subscription,'relay subscription refused');return;}
          if(process.foreground)subscription.connections.forEach(connection=>connect(subscription,connection));deadline(subscription);
        },
        close(input:unknown){active();const request=parseRelayClose(input),subscription=subscriptions.get(request.subId);if(subscription)finish(subscription);},
        revoke,
      });
}
/** Logical intent survives transport suspension. Generation revocation is terminal. */
export function createRelaySubscriptions(port:NativeRelayStreamPort,destinations:()=>readonly string[],
  options:Readonly<{domain?:'relay'|'outbox';now?:()=>number;random?:()=>number;retryMs?:readonly number[]}>= {}) {
  const now=options.now??(()=>performance.now()),retryMs=options.retryMs??SUBSCRIPTION_LIMITS.retryMs;
  if(retryMs.length!==SUBSCRIPTION_LIMITS.retries||retryMs.some(ms=>!Number.isSafeInteger(ms)||ms<1||ms>16000))throw new RelaySubscriptionError();
  let foreground=true,total=0;
  const sessions=new Map<string,{pause:()=>void;resume:(stagger:boolean)=>void;revoke:()=>void}>();
  const newId=()=> {
    const id=port.newInstanceId();
    if(!uuid.test(id))throw new RelaySubscriptionError();
    return id;
  };
  const lifecycle=relayAvailability((active,stagger)=>{
    if(foreground===active)return;
    foreground=active;
    for(const session of Array.from(sessions.values()))if(active)session.resume(stagger);else session.pause();
  });
  const process:SessionProcess={port,newId,destinations,domain:options.domain??'relay',now,random:options.random??Math.random,retryMs,sessions,
    get foreground(){return foreground;},pause:()=>lifecycle.setForeground(false),
    get total(){return total;},set total(value){total=value;}};
  return Object.freeze({
    ...lifecycle,
    session(owner:RelaySubscriptionOwner) {
      const registration=decodeNativeRegistration(owner.registration);
      if(!registration.domains.includes(process.domain)||sessions.has(registration.generation)||sessions.size>=SUBSCRIPTION_LIMITS.sessions)throw new RelaySubscriptionError();
      owner.assertActive();
      return createSession(owner,registration,process);
    },
    /** Separate exact-pin read authority; no ordinary namespace grant is synthesized. */
    legacySession(owner:RelaySubscriptionOwner,isTokenActive:(token:string)=>boolean) {
      const registration=decodeNativeRegistration(owner.registration),context=registration.legacyReadOnly;
      if(!context||process.domain!=='relay'||registration.domains.length!==0||sessions.has(registration.generation)||sessions.size>=SUBSCRIPTION_LIMITS.sessions)throw new RelaySubscriptionError('legacy session denied');
      const captured=captureLegacyReadOnly(context,{publisher:registration.publisher,appId:registration.appId,version:registration.version,eventId:context.eventId,htmlHash:context.htmlHash},registration.domains);
      owner.assertActive();
      return createSession(owner,registration,process,Object.freeze({relays:captured.relays,isTokenActive}));
    },
    revokeAll(){for(const session of Array.from(sessions.values()))session.revoke();},
  });
}
