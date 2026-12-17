import type {NappletMessage} from '@kehto/runtime';

type Cleanup = {message: NappletMessage; resolve(value: NappletMessage): void; reject(error: Error): void};
const unavailable = () => new Error('Native capability unavailable');

// Private registrations are scoped to one native client. A guest can reuse its
// subId, but it can neither choose a native handle nor issue these controls.
function registration(message: NappletMessage, opening: boolean) {
  const fields = message as {subId?: string; token?: string; listener?: string};
  const type: string = message.type;
  if (type === (opening ? 'neighbor.subscribe' : 'neighbor.close')) return fields.subId && 'relay:' + fields.subId;
  if (type === (opening ? 'neighbor.outboxStart' : 'neighbor.outboxClose')) return fields.token && 'outbox:' + fields.token;
  if (type === (opening ? 'neighbor.changes' : 'neighbor.unwatch')) return fields.listener && 'feed:' + fields.listener;
  return undefined;
}

export function createNeighborCleanup() {
  const live = new Set<string>();
  const closing: Cleanup[] = [];
  return {
    // At most three Relay and three Outbox subscriptions plus one change feed.
    // Never reserve cleanup capacity for a start rejected before admission.
    admit(message: NappletMessage) {
      const handle = registration(message, true);
      if (typeof handle !== 'string' || live.has(handle)) return true;
      if (live.size + closing.length >= 7) return false;
      live.add(handle);
      return true;
    },
    retire(message: NappletMessage, drain: () => void) {
      const handle = registration(message, false);
      if (typeof handle !== 'string') return;
      if (!live.delete(handle)) return Promise.reject(unavailable());
      return new Promise<NappletMessage>((resolve, reject) => {
        closing.push({message: {...message}, resolve, reject});
        drain();
      });
    },
    take: () => closing.shift(),
    destroy() {
      live.clear();
      for (const work of closing.splice(0)) work.reject(unavailable());
    },
  };
}
