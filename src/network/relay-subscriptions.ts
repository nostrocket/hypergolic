import {LinkTiming, StreamCounters} from './relay-diagnostics.ts';
import { createConnector, initialDeadline, stopConnection, type Connection, type Emit, type LegacyAuthority,
  type NativeRelayStreamPort, type SessionProcess, type Subscription } from './relay-stream-connection.ts';
export type { NativeRelayStreamPort } from './relay-stream-connection.ts';
import type { FeedNotices } from './feed-notices.ts';
import {streamHistory} from './stream-history.ts';
import {relayAvailability} from './relay-stream-lifecycle.ts';
import {directRecipientFilters} from '../relay/direct-receive.ts';
import {RequestHistory} from '../runtime/request-history.ts';
import {captureLegacyReadOnly} from '../napplets/legacy-read-only.ts';
import { OUTBOX_LIST_LIMITS } from '../outbox/relay-list.ts';
import { normalizeRelayUrl, MAX_RELAYS_PER_ROLE } from './relay-settings.ts';
import { decodeNativeRegistration, type NativeRegistration } from '../runtime/capability-protocol.ts';
import { parseRelaySubscribe, parseRelayClose, RelaySubscriptionError, SUBSCRIPTION_LIMITS,
  type RelaySubscribeRequest, type RelaySubscriptionMessage } from './relay-subscription-contract.ts';

export interface RelaySubscriptionOwner {readonly registration:NativeRegistration;assertActive():void;}
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function clearNotice(subscription:Subscription) {
  subscription.notice?.();
  subscription.notice=undefined;
}

function createRecovery(process:SessionProcess, registration:NativeRegistration,
  callbacks:Pick<CommandScope,'active'|'finish'|'gap'> & {
    emit:(subscription:Subscription,message:RelaySubscriptionMessage)=>boolean;
    eose:(subscription:Subscription)=>void;
  }, legacy?:LegacyAuthority) {
  const {active,finish,gap,emit,eose}=callbacks;
  function interrupted(subscription:Subscription) {
    const close=()=>finish(subscription,'relay connection failed');
    const notices=process.notices;
    if(!notices||!subscription.wasLive||(subscription.planned&&!subscription.refreshPlan)){close();return;}
    try{active();}catch{finish(subscription);return;}
    const until=subscription.restartUntil??process.now()+30_000;
    const remaining=until-process.now();
    if(remaining<=0){close();return;}
    subscription.restartUntil=until;
    // A history deadline can fire during backoff. Nothing may reopen
    // behind the prompt until the user explicitly restarts the feed.
    subscription.epoch++;
    for(const link of subscription.connections){
      stopConnection(link);
      link.retryAt=null;
    }
    if(subscription.initialTimer!==null)clearTimeout(subscription.initialTimer);
    clearNotice(subscription);
    const epoch=subscription.epoch;
    const restart=()=>{
      if(subscription.ended||!process.foreground||epoch!==subscription.epoch)return;
      if(process.now()>=until){close();return;}
      try{active();}catch{finish(subscription);return;}
      clearNotice(subscription);
      if(subscription.initialTimer!==null)clearTimeout(subscription.initialTimer);
      subscription.initialTimer=null;
      subscription.restartUntil=undefined;
      subscription.remaining=undefined;
      for(const link of subscription.connections)link.attempts=0;
      if(subscription.refreshPlan)subscription.refreshPlan();
      else restore(subscription,true);
    };
    subscription.initialTimer=setTimeout(close,remaining);
    subscription.notice=notices.show(registration,close,restart);
  }
  const connect=createConnector(process,{active,emit,eose,finish,gap,interrupted},legacy);
  const deadline=(subscription:Subscription)=>initialDeadline(subscription,process,eose,
    sub=>sub.wasLive?interrupted(sub):finish(sub,'relay timeout'));
  function restore(subscription:Subscription,stagger:boolean) {
    if(!process.foreground||subscription.ended)return;
    subscription.epoch++;
    if(subscription.eose)subscription.backfill=0;
    subscription.eose=false;
    const epoch=subscription.epoch;
    const eligible=subscription.connections.filter(link=>!link.blocked&&
      (link.retryAt!==null||link.attempts<SUBSCRIPTION_LIMITS.retries));
    if(!eligible.length){interrupted(subscription);return;}
    for(const link of eligible)link.state='opening';
    for(const link of eligible){
      if(subscription.ended||subscription.epoch!==epoch)break;
      const jitter=stagger?50+Math.floor(process.random()*250):0;
      const delay=Math.max(jitter,(link.retryAt??0)-process.now());
      if(!delay)connect(subscription,link);
      else link.retry=setTimeout(()=>{
        if(subscription.epoch!==epoch)return;
        link.retry=null;
        connect(subscription,link);
      },delay);
    }
    deadline(subscription);
  }
  return {connect,deadline,restore,interrupted};
}

function pauseSubscriptions(process:SessionProcess,subscriptions:Map<string,Subscription>,path:boolean) {
  for(const subscription of subscriptions.values()){
    subscription.epoch++;
    if(subscription.initialTimer!==null)clearTimeout(subscription.initialTimer);
    subscription.initialTimer=null;
    if(subscription.restartUntil!==undefined)clearNotice(subscription);
    else if(!subscription.eose&&subscription.initialStarted!==undefined&&(path||subscription.planned)){
      const elapsed=process.now()-subscription.initialStarted;
      subscription.remaining=Math.max(0,(subscription.remaining??subscription.initialTimeoutMs)-elapsed);
    }
    subscription.initialStarted=undefined;
    for(const link of subscription.connections){
      if(link.stop){
        link.history.interrupt();
        if(link.state==='eose'){
          if(process.now()-link.liveSince>=30_000)link.attempts=0;
        }else if(link.attempts<SUBSCRIPTION_LIMITS.retries){
          // An actual opening interrupted by a path switch counts once.
          // Cancelling a pending timer consumes no additional attempt.
          link.attempts++;
          link.retryAt=0;
        }
        link.state='failed';
      }
      stopConnection(link);
    }
  }
}

function createSession(owner:RelaySubscriptionOwner,registration:NativeRegistration,process:SessionProcess,legacy?:LegacyAuthority) {
  const {sessions}=process;
  let revoked=false;
  const subscriptions=new Map<string,Subscription>(),callerIds=new RequestHistory(SUBSCRIPTION_LIMITS.callerIds);
  const active=()=>{if(revoked)throw new RelaySubscriptionError('relay owner revoked');owner.assertActive();};
  function gap(subscription:Subscription) {
    if(subscription.notice||subscription.ended||!process.foreground||!process.notices)return;
    try{active();}catch{finish(subscription);return;}
    subscription.notice=process.notices.show(registration,()=>clearNotice(subscription));
  }
  function finish(subscription:Subscription,reason?:string) {
    if(subscription.ended)return;
    subscription.ended=true;subscription.epoch++;if(subscription.initialTimer!==null)clearTimeout(subscription.initialTimer);subscription.initialTimer=null;subscriptions.delete(subscription.request.subId);process.total--;
    subscription.counters.finish();
    clearNotice(subscription);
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
      subscription.remaining=undefined;
      if(subscription.connections.some(link=>link.state==='failed'&&link.retry===null))gap(subscription);
      subscription.eose=true;if(subscription.initialTimer!==null)clearTimeout(subscription.initialTimer);subscription.initialTimer=null;emit(subscription,Object.freeze({type:'relay.eose',subId:subscription.request.subId}));
    }
  }
  const {connect,deadline,restore,interrupted}=createRecovery(process,registration,{active,finish,gap,emit,eose},legacy);
  const pause=(path:boolean)=>pauseSubscriptions(process,subscriptions,path);
  function resume(stagger:boolean) {
    try{active();}catch{revoke();return;}
    for(const subscription of Array.from(subscriptions.values())) {
      if(subscription.restartUntil!==undefined)interrupted(subscription);
      else if(!subscription.planned)restore(subscription,stagger||process.total>1);
    }
  }
  function revoke() {
    if(revoked)return;
    revoked=true;for(const subscription of Array.from(subscriptions.values()))finish(subscription);sessions.delete(registration.generation);
  }
  sessions.set(registration.generation,{pause,resume,revoke});
  return sessionCommands({process,registration,subscriptions,callerIds,active,connect,deadline,finish,revoke,legacy,restore,gap});
}
type CommandScope={restore:(subscription:Subscription,stagger:boolean)=>void;gap:(subscription:Subscription)=>void;legacy?:LegacyAuthority;registration:NativeRegistration;process:SessionProcess;subscriptions:Map<string,Subscription>;callerIds:RequestHistory;
  active:()=>void;connect:(subscription:Subscription,connection:Connection)=>void;deadline:(subscription:Subscription)=>void;
  finish:(subscription:Subscription,reason?:string)=>void;revoke:()=>void};

function connection(relay:string,request:RelaySubscribeRequest,counters:StreamCounters):Connection {
  return {history:streamHistory(request.filters),retryAt:null,blocked:false,handshake:null,
    id:'',sub:'',relay,stop:null,retry:null,timing:new LinkTiming(counters),liveSince:0,revision:0,attempts:0,
    state:'opening',windowStart:0,frames:0};
}
function plannedRelays(input:readonly string[]):readonly string[] {
  if(!Array.isArray(input)||input.length<1||input.length>OUTBOX_LIST_LIMITS.relays)throw new RelaySubscriptionError('relay plan limit');
  const selected=input.map(normalizeRelayUrl);
  if(new Set(selected).size!==selected.length)throw new RelaySubscriptionError('relay plan duplicate');
  return selected;
}

type StreamPlan=Readonly<{relays:readonly string[];limit:number;timeoutMs:number;refresh?:()=>void}>;

function admitSubscription(scope:CommandScope,input:unknown,authorityToken:string|undefined,
  plan:StreamPlan|undefined,direct:boolean) {
  const {active,registration,process,subscriptions}=scope;
  const destinations=process.destinations;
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
  return {request,selected};
}

function sessionCommands(scope:CommandScope) {
  const {process,subscriptions,callerIds,active,connect,deadline,finish,revoke}=scope;
  function subscribe(input:unknown,send:Emit,authorityToken?:string,plan?:StreamPlan,direct=false) {
    const {request,selected}=admitSubscription(scope,input,authorityToken,plan,direct);
    const counters=new StreamCounters();
    const subscription:Subscription={request,emit:send,counters,connections:selected.map(relay=>connection(relay,request,counters)),wasLive:false,refreshPlan:plan?.refresh,ids:new Set(),refused:new Set(),ended:false,eose:false,epoch:0,authorityToken,planned:!!plan,legacy:!!scope.legacy,backfillLimit:plan?.limit??32,backfill:0,initialTimeoutMs:plan?.timeoutMs??15000,initialTimer:null};
    if(callerIds.claim(request.subId))throw new RelaySubscriptionError('relay subscription limit or reused ID');
    subscriptions.set(request.subId,subscription);process.total++;
    counters.admit();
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
          const connected = process.foreground && link.timing.received;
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
    subscribePlanned(input:unknown,send:Emit,authorityToken:string,relays:readonly string[],limit:number,timeoutMs=15000,refresh?:()=>void) {subscribe(input,send,authorityToken,{relays,limit,timeoutMs,refresh});},
    waitingForRestart(subId:string){return subscriptions.get(subId)?.restartUntil!==undefined;},
    replan(subId:string,relays:readonly string[],timeoutMs:number) {
      active();const selected=plannedRelays(relays),subscription=subscriptions.get(subId);
      if(!subscription||!subscription.planned||!Number.isSafeInteger(timeoutMs)||timeoutMs<1||timeoutMs>15000)throw new RelaySubscriptionError('relay plan unavailable');
      if(subscription.restartUntil!==undefined)return;
      subscription.initialTimeoutMs=timeoutMs;
      const previous=new Map<string,Connection>();
      for(const link of subscription.connections){
        stopConnection(link);
        previous.set(link.relay,link);
      }
      subscription.connections=[];
      for(const relay of selected){
        if(subscription.refused.has(relay))continue;
        subscription.connections.push(previous.get(relay)??connection(relay,subscription.request,subscription.counters));
        previous.delete(relay);
      }
      if(subscription.wasLive&&previous.size)scope.gap(subscription);
      if(!subscription.connections.length){finish(subscription,'relay subscription refused');return;}
      scope.restore(subscription,false);
    },
    close(input:unknown){active();const request=parseRelayClose(input),subscription=subscriptions.get(request.subId);if(subscription)finish(subscription);},
    revoke,
  });
}
/** Logical intent survives transport suspension. Generation revocation is terminal. */
export function createRelaySubscriptions(port:NativeRelayStreamPort,destinations:()=>readonly string[],
  options:Readonly<{notices?:FeedNotices;domain?:'relay'|'outbox';now?:()=>number;random?:()=>number;retryMs?:readonly number[]}>= {}) {
  const now=options.now??(()=>performance.now()),retryMs=options.retryMs??SUBSCRIPTION_LIMITS.retryMs;
  if(retryMs.length!==SUBSCRIPTION_LIMITS.retries||retryMs.some(ms=>!Number.isSafeInteger(ms)||ms<1||ms>16000))throw new RelaySubscriptionError();
  let foreground=true,total=0;
  const sessions=new Map<string,{pause:(path:boolean)=>void;resume:(stagger:boolean)=>void;revoke:()=>void}>();
  const newId=()=> {
    const id=port.newInstanceId();
    if(!uuid.test(id))throw new RelaySubscriptionError();
    return id;
  };
  const lifecycle=relayAvailability((active,stagger)=>{
    if(foreground===active)return;
    foreground=active;
    for(const session of Array.from(sessions.values()))if(active)session.resume(stagger);else session.pause(stagger);
  });
  const process:SessionProcess={notices:options.notices,port,newId,destinations,domain:options.domain??'relay',now,random:options.random??Math.random,retryMs,sessions,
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
