import type { NostrEvent } from 'nostr-tools/pure';
import { queryMatches, type QueryFilter } from './relay-query-contract.ts';

/** Per peer and filter. Timestamps cannot prove overlap when events arrive out of order. */
export function streamHistory(filters: readonly QueryFilter[]) {
  const windows = filters.map(filter => ({
    filter, limit: filter.limit as number, count: 0,
    anchor: undefined as string | undefined, overlap: false,
    newest: undefined as {id: string; createdAt: number} | undefined,
  }));
  let replay = false;
  let truncated = false;
  return {
    interrupt() {
      if (replay) return;
      replay = true;
      for (const window of windows) {
        window.anchor = window.newest?.id;
        window.overlap = false;
      }
    },
    prepare(event: NostrEvent, live: boolean, duplicate: boolean) {
      const matching = windows.filter(window => (live || duplicate || window.count < window.limit) &&
        queryMatches(event, window.filter, live ? 'live' : 'stored'));
      if (!matching.length) {
        truncated = true;
        return;
      }
      // A paused renderer did not receive this event. Commit its allowance and
      // anchor only after delivery, so the next replay can still supply it.
      return () => {
        for (const window of matching) {
          if (window.anchor === event.id) window.overlap = true;
          if (!live && !duplicate) window.count++;
          const previous = window.newest;
          if (!previous || event.created_at > previous.createdAt ||
              (event.created_at === previous.createdAt && event.id < previous.id)) {
            window.newest = {id: event.id, createdAt: event.created_at};
          }
        }
      };
    },
    truncate() { truncated = true; },
    complete() {
      const gap = truncated || (replay && windows.some(window =>
        window.limit === 0 || (!window.overlap && (window.anchor !== undefined || window.count === window.limit))));
      for (const window of windows) window.count = 0;
      replay = false;
      truncated = false;
      return gap;
    },
  };
}
