import {allowsReviewedData} from './reviewed-data-access.ts';
import type {createDirectReceiver} from '../relay/direct-receive.ts';
import {utf8Bytes} from '../storage/codec.ts';
import {decodeNativeRegistration,decodeNativeRequest,type NativeRegistration} from './capability-protocol.ts';
import {parseRelaySubscribe,parseRelayClose,type RelaySubscribeRequest,type RelaySubscriptionMessage} from '../network/relay-subscription-contract.ts';
import {createRelaySubscriptions} from '../network/relay-subscriptions.ts';

/** Immutable native admission and final native delivery authority remain app-only. */
export interface NativeRelaySubscriptionPort {
  take(token:string):string|null;
  accept(token:string):boolean;
  isActive(token:string):boolean;
  mayDeliver(token:string):boolean;
  canSend?(token:string):boolean;
  send(token:string,response:string):boolean|'paused';
  close(token:string):void;
}
export interface RelayEventOwner {
  readonly registration: NativeRegistration;
  readonly diagnostics?: import('./napplet-diagnostics.ts').NappletDiagnostics;
  assertActive(): void;
  allowAuthor?(author: string): boolean;
}
export function createStreamDeliveryQueue(native:NativeRelaySubscriptionPort, token:string, subId:string,
  domain:'relay'|'outbox', active:()=>void, stopProducer:()=>void, terminalSent:()=>void, allowAuthor?: RelayEventOwner['allowAuthor']) {
  const messages:{wire:string;bytes:number;terminal:boolean;author?:string}[]=[];
  let queuedBytes=0,closing=false;
  function drain() {
    while(messages.length && native.mayDeliver(token) && (native.canSend?.(token) ?? true)) {
      active();
      if(!native.isActive(token))throw new Error('Native stream revoked');
      const row=messages[0]!;
      if (row.author && allowAuthor?.(row.author) === false) {
        messages.shift(); queuedBytes -= row.bytes; continue;
      }
      const sent=native.send(token,row.wire);
      if(sent==='paused')return;
      if(!sent)throw new Error('Native stream unavailable');
      messages.shift();queuedBytes-=row.bytes;
      if(row.terminal){terminalSent();return;}
    }
  }
  return {drain,send(message:{type:string;subId:string;reason?:string;result?:{event:{pubkey:string};direct?:{plaintext:string;recipient:string}}}):boolean|'paused' {
    active();
    if(!native.isActive(token))throw new Error('Native stream revoked');
    if(!native.mayDeliver(token))return 'paused';
    if(closing)return false;
    const author = message.result?.event.pubkey;
    if (author && allowAuthor?.(author) === false) return true;
    let wire=JSON.stringify(message),bytes=utf8Bytes(wire);
    closing=message.type===domain+'.closed';
    if(bytes>66*1024 || messages.length>=32 || queuedBytes+bytes>512*1024) {
      messages.length=0;queuedBytes=0;closing=true;
      wire=JSON.stringify({type:domain+'.closed',subId,reason:domain+' delivery limit'});bytes=utf8Bytes(wire);
      stopProducer();
    }
    messages.push({wire,bytes,terminal:closing,...(!closing && author ? {author} : {})});queuedBytes+=bytes;drain();return true;
  }};
}
export function createRelaySubscriptionBroker(native:NativeRelaySubscriptionPort,
  manager:ReturnType<typeof createRelaySubscriptions>,owner: RelayEventOwner, receiver?: ReturnType<typeof createDirectReceiver>) {
  const registration=decodeNativeRegistration(owner.registration),expected=JSON.stringify(registration);
  const direct = allowsReviewedData(registration, 'relay') ? receiver : undefined;
  const session=manager.session({registration,assertActive:owner.assertActive});
  const tokens=new Map<string,string>(),queues=new Map<string,ReturnType<typeof createStreamDeliveryQueue>>();
  const permissions = new Map<string, AbortController>();
  let disposed=false,watcher:ReturnType<typeof setInterval>|null=null;
  const active=()=>{if(disposed)throw new Error('Relay owner revoked');owner.assertActive();};
  function forget(subId:string) {
    tokens.delete(subId);queues.delete(subId);
    permissions.get(subId)?.abort(); permissions.delete(subId);
    if(tokens.size===0&&watcher!==null){clearInterval(watcher);watcher=null;}
  }
  const stop=(subId:string)=> {
    const token=tokens.get(subId);if(!token)return;
    forget(subId);native.close(token);
    try{session.close({type:'relay.close',id:'host-close',subId});}catch{revoke();}
  };
  function revoke() {
    if(disposed)return;disposed=true;
    for(const token of tokens.values())try{native.close(token);}catch{/* Native generation teardown is terminal too. */}
    for (const controller of permissions.values()) controller.abort();
    permissions.clear(); tokens.clear();queues.clear();session.revoke();if(watcher!==null)clearInterval(watcher);watcher=null;
  }
  function directStream(request: RelaySubscribeRequest, token: string, queue: ReturnType<typeof createStreamDeliveryQueue>) {
    const {subId} = request;
    const controller = new AbortController();
    permissions.set(subId, controller);
    const timer = setTimeout(() => controller.abort(), 90_000);
    const live = () => {
      active();
      if (tokens.get(subId) !== token || !native.isActive(token) || !native.mayDeliver(token)) throw Error('direct-message stream closed');
    };
    const start = async () => {
      try {
        const receiver = await direct!(registration, controller.signal, live, () => stop(subId));
        clearTimeout(timer);
        receiver.active();
        let pending = 0;
        let tail = Promise.resolve();
        session.subscribeDirect(request, (message: RelaySubscriptionMessage) => {
          if (++pending > 16) { stop(subId); return false; }
          tail = tail.then(async () => {
            receiver.active();
            if (message.type === 'relay.event') {
              if (owner.allowAuthor?.(message.result.event.pubkey) === false) return;
              const opened = await receiver.open(message.result.event);
              receiver.active();
              if (opened && queue.send({...message,result:{event:message.result.event,direct:opened}}) !== true) stop(subId);
            } else if (queue.send(message) !== true) stop(subId);
          }).catch(() => stop(subId)).finally(() => { pending--; });
          return true;
        }, token);
      } catch (error) {
        if (tokens.get(subId) !== token) return;
        const reason = error instanceof Error && error.message === 'selected signer cannot decrypt' ? error.message : 'direct-message subscription unavailable';
        try { if (queue.send({type:'relay.closed',subId,reason}) !== true) stop(subId); }
        catch { stop(subId); }
      } finally { clearTimeout(timer); }
    };
    void start();
  }
  return Object.freeze({
    revoke,
    relayStatus() { active(); return session.relayStatus(); },
    close(input:unknown){active();const request=parseRelayClose(input);stop(request.subId);},
    dispatch(token:string) {
      let trace: ReturnType<NonNullable<typeof owner.diagnostics>['relay']> | undefined;
      let handled=false, request:RelaySubscribeRequest|undefined;
      try {
        active();const raw=native.take(token);if(raw===null)return;
        const captured=decodeNativeRequest(raw);
        if(JSON.stringify(captured.registration)!==expected)throw new Error('Native owner mismatch');
        const selected=parseRelaySubscribe(captured.request,'relay',Boolean(direct));
        request=selected;
        if(tokens.has(selected.subId)||!native.accept(token))throw new Error('Native stream unavailable');
        active();tokens.set(selected.subId,token);
        const queue=createStreamDeliveryQueue(native,token,selected.subId,'relay',active,
          ()=>session.close({type:'relay.close',id:'relay-delivery-limit',subId:selected.subId}),()=>forget(selected.subId),owner.allowAuthor);
        queues.set(selected.subId,queue);
        if (selected.direct) directStream(selected, token, queue);
        else {
          trace = owner.diagnostics?.relay(selected, captured.request);
          session.subscribe(selected,message=> {
          if (message.type === 'relay.event' && owner.allowAuthor?.(message.result.event.pubkey) === false) return true;
          trace?.observe(message);
          try {
            return queue.send(message);
          }catch{stop(selected.subId);return false;}
          },token);
        }
        handled=true;
        if(tokens.size>0&&watcher===null)watcher=setInterval(()=> {
          try{active();for(const [subId,current] of tokens)if(!native.isActive(current))stop(subId);else queues.get(subId)?.drain();}
          catch{revoke();}
        },25);
      }catch(error){
        trace?.rejected(error instanceof Error && error.message === 'relay destination denied');
        // Only an exact, accepted native token can report a rejected stream start.
        if(request&&tokens.get(request.subId)===token) {
          try {
            active();
            const terminal={type:'relay.closed',subId:request.subId,reason:'relay subscription unavailable'};
            handled=native.isActive(token)&&native.mayDeliver(token)&&native.send(token,JSON.stringify(terminal))===true;
            if(handled)forget(request.subId); // Native transport retains this terminal until ACK.
          }catch{/* Revoked or undeliverable recipients have no terminal push. */}
        }
      }finally{if(!handled)try{
        if(request&&tokens.get(request.subId)===token)stop(request.subId);else native.close(token);
      }catch{revoke();}}
    },
  });
}
