export interface RelayLifecycleSource {
  relayLifecycle():string;
  relayNetwork():string;
  addListener(name:'onRelayLifecycle'|'onRelayNetwork',listener:(event:unknown)=>void):{remove():void};
}
export interface RelayLifecycleTarget {
  setForeground(active:boolean):void;
  setNetwork(available:boolean,revision:number):void;
}

// A path change invalidates sockets even when the device never reports offline.
// Native foreground and network revisions are independent.
export function relayAvailability(change:(active:boolean,pathChange:boolean)=>void):RelayLifecycleTarget {
  let foreground=true,online=true,revision=-1;
  return {
    setForeground(active) {
      foreground=active;
      change(foreground&&online,false);
    },
    setNetwork(available,next) {
      if(!Number.isSafeInteger(next)||next<=revision||typeof available!=='boolean')return;
      const switched=revision>=0&&online&&available;
      const changed=online!==available;
      revision=next;online=available;
      if(!foreground||(!changed&&!switched))return;
      if(switched)change(false,true);
      change(online,true);
    },
  };
}

function signal(raw:unknown,key:'active'|'available') {
  if(typeof raw!=='string'||!raw||raw.length>256)return;
  try {
    const value=JSON.parse(raw);
    if(value&&Object.keys(value).length===2&&typeof value[key]==='boolean'&&
      Number.isSafeInteger(value.revision)&&value.revision>=0) {
      return {state:value[key] as boolean,revision:value.revision as number};
    }
  } catch { /* Unknown signal. Never infer that the app is active. */ }
}

/** Subscribe before reading both snapshots so a return during setup cannot be missed. */
export function observeRelayLifecycle(source:RelayLifecycleSource,manager:RelayLifecycleTarget):()=>void {
  let attached=true,ready=false,revision=-1,foreground=false;
  manager.setForeground(false);
  function lifecycle(raw:unknown) {
    if(!attached)return;
    const value=signal(raw,'active');
    if(!value||value.revision<=revision)return;
    // A newer epoch can hide a complete background/return cycle.
    manager.setForeground(false);
    foreground=value.state;revision=value.revision;
    if(ready)manager.setForeground(foreground);
  }
  function network(raw:unknown) {
    if(!attached)return;
    const value=signal(raw,'available');
    if(value)manager.setNetwork(value.state,value.revision);
  }
  const event=(apply:(raw:unknown)=>void)=>(input:unknown)=>{
    if(input&&typeof input==='object'&&Object.keys(input).length===1&&'snapshot' in input)apply(input.snapshot);
  };
  const lifecycleListener=source.addListener('onRelayLifecycle',event(lifecycle));
  const networkListener=source.addListener('onRelayNetwork',event(network));
  network(source.relayNetwork());
  lifecycle(source.relayLifecycle());
  ready=true;manager.setForeground(foreground);
  return()=>{
    attached=false;
    lifecycleListener.remove();networkListener.remove();
    manager.setForeground(false);
  };
}
