import {nativeRelayReads} from './relay-read-queue';
import type { FeedNotices } from './feed-notices';
import {requireNativeModule} from 'expo';
import {createRelaySubscriptions,type NativeRelayStreamPort} from './relay-subscriptions';

import {relayAvailability,observeRelayLifecycle,type RelayLifecycleTarget,type RelayLifecycleSource} from './relay-stream-lifecycle.ts';

interface StreamModule extends RelayLifecycleSource {
  newInstanceId():string;
  startRelayStream(id:string,token:string,url:string,request:string,subId:string):boolean;
  acknowledgeRelayStream(id:string,sequence:number):void;
  cancelRelayStream(id:string):void;
  addListener(name:'onRelayStream'|'onRelayLifecycle'|'onRelayNetwork',listener:(event:unknown)=>void):{remove():void};
}
/** App-only native stream events; no socket, URL hook or lookup token enters WebView props. */
export function loadNativeRelayStreamPort():NativeRelayStreamPort {
  const module=requireNativeModule<StreamModule>('HypergolicNappletHost');
  const port:NativeRelayStreamPort={newInstanceId:()=>module.newInstanceId(),
    open(id,url,request,subId,frame,failed,token) {
      if(typeof token!=='string')throw new Error('Native relay owner unavailable');
      let live=true,sequence=0;
      const stop=()=>{if(!live)return;live=false;listener.remove();module.cancelRelayStream(id);};
      const listener=module.addListener('onRelayStream',input=> {
        if(!live||!input||typeof input!=='object'||!('operationId' in input)||input.operationId!==id)return;
        const event=input as Record<string,unknown>;
        if(Object.keys(event).length===2&&event.failed===true){stop();failed();return;}
        if(Object.keys(event).length!==3||typeof event.frame!=='string'||new TextEncoder().encode(event.frame).length>66*1024||
          !Number.isSafeInteger(event.sequence)||event.sequence!==sequence+1){stop();failed();return;}
        sequence=event.sequence as number;
        try{frame(event.frame);if(live)module.acknowledgeRelayStream(id,sequence);}
        catch{stop();failed();}
      });
      try{if(!module.startRelayStream(id,token,url,request,subId))throw new Error('Native relay stream unavailable');}
      catch(error){stop();throw error;}
      return stop;
    }};
  return Object.freeze(port);
}
export function attachNativeRelayLifecycle(manager:RelayLifecycleTarget):()=>void {
  return observeRelayLifecycle(requireNativeModule<StreamModule>('HypergolicNappletHost'),manager);
}
export function loadNativeRelaySubscriptions(destinations:()=>readonly string[], notices?: FeedNotices) {
  const manager=createRelaySubscriptions(loadNativeRelayStreamPort(),destinations,{notices});
  let lastPath = -1;
  const reads=relayAvailability(active => nativeRelayReads.setForeground(active));
  const detach=attachNativeRelayLifecycle({
    setForeground(active) {
      reads.setForeground(active);
      manager.setForeground(active);
    },
    setNetwork(available,revision) {
      if (revision > lastPath) {
        if (lastPath >= 0) nativeRelayReads.networkChanged();
        lastPath = revision;
      }
      reads.setNetwork(available,revision);
      manager.setNetwork(available,revision);
    },
  });
  return Object.freeze({...manager,dispose(){detach();manager.revokeAll();}});
}
