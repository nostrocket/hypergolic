import type {ConnectedPeer} from './control.ts';

export const chunkBytes = 8192;
export const maxBytes = 10 * 1024 * 1024;
export const idleMs = 15_000;
export const lifetimeMs = 300_000;
export type Message = Record<string, unknown>;
export type SendControl = (session:string, packet:Message)=>Promise<void>;
export function peerId(peer:ConnectedPeer) { return JSON.stringify([peer.owner.user,peer.peerKey,peer.session]); }
export function checkContent(condition:unknown): asserts condition {
  if (!condition) throw new Error('invalid');
}
export function sizeOf(value:unknown, limit=maxBytes): number {
  checkContent(typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= limit);
  return value;
}
export function validTarget(wireKey:unknown, scope:unknown) {
  checkContent(wireKey === 'nearby' || typeof wireKey === 'string' && /^[0-9a-f]{64}$/.test(wireKey));
  checkContent(scope === 'peer' || scope === 'neighborhood');
}
type Pending = {session:string; step:number; finish:(payload?:Message)=>void};

/** Each request grants credit for one matching reply from the same authenticated channel. */
export function createContentRequests(send:SendControl, random:()=>string) {
  const pending = new Map<string,Pending>();
  const clients = new Map<string,{session:string; deadline:number}>();
  const key = (peer:ConnectedPeer,id:string)=>peerId(peer) + id;
  async function transfer<T>(peer:ConnectedPeer, operation:(call:(data:Message)=>Promise<Message>)=>Promise<T>) {
    peer.owner.assertActive();
    checkContent(!peer.ephemeral && clients.size < 4 && [...clients.values()].filter(c=>c.session===peer.session).length < 2);
    const id = random(), tag = key(peer,id), state = {session:peer.session,deadline:Date.now()+lifetimeMs};
    checkContent(/^[0-9a-f]{32}$/.test(id) && !clients.has(tag));
    clients.set(tag,state);
    let step = 0;
    function call(data:Message) {
      peer.owner.assertActive();
      checkContent(clients.get(tag) === state && Date.now() < state.deadline && !pending.has(tag));
      const current = step++;
      return new Promise<Message>((resolve,reject)=>{
        const timer = setTimeout(()=>finish(), Math.min(idleMs, Math.max(1,state.deadline-Date.now())));
        function finish(payload?: Message) {
          clearTimeout(timer);
          if (pending.get(tag)?.finish !== finish) return;
          pending.delete(tag);
          if (payload?.ok === true) resolve(payload);
          else reject(new Error(payload?.error === 'not found' ? 'not found' : 'denied'));
        }
        pending.set(tag,{session:peer.session,step:current,finish});
        void send(peer.session,{...data,type:'content',id,step:current}).catch(()=>finish());
      });
    }
    try {return await operation(call);}
    finally {
      clients.delete(tag);
      pending.get(tag)?.finish();
      void send(peer.session,{type:'content',id,step,op:'close'}).catch(()=>{});
    }
  }
  function reply(peer:ConnectedPeer, message:Message) {
    const row = pending.get(key(peer,String(message.id)));
    if (row && message.step === row.step) row.finish(message);
  }
  function close(session:string) {
    for (const [tag,row] of clients) if(row.session===session) clients.delete(tag);
    for (const row of pending.values()) if(row.session===session) row.finish();
  }
  return {transfer,reply,close};
}
