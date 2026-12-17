type Batch = {type: string; events?: unknown; error?: unknown};
export function observeNeighborChanges(read: (type: string, listener: string, current?: () => boolean) => Promise<Batch>,
  newId: () => string, send: (event: object) => void, live: () => boolean) {
  let listener = '';
  let timer = 0;
  function stop() {
    const old = listener;
    listener = '';
    window.clearTimeout(timer);
    if (old) void read('neighbor.unwatch', old).catch(() => {});
  }
  function start() {
    if (listener) return;
    const id = listener = newId();
    const current = () => live() && listener === id;
    async function poll() {
      if (!current()) return;
      try {
        const batch = await read('neighbor.changes', id, current);
        if (!current()) return;
        if (batch.error || !Array.isArray(batch.events)) throw Error('denied');
        for (const event of batch.events) send({type: 'neighbor.event', event});
        if (current()) timer = window.setTimeout(() => void poll(), 0);
      } catch {
        // A temporarily ineligible card keeps its listener and polls again after focus returns.
        if (current()) timer = window.setTimeout(() => void poll(), 1500);
      }
    }
    void poll();
  }
  return {start, stop};
}
