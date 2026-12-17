import type {RendererExit} from './renderer-recovery.ts';

export type RendererEvent = RendererExit | 'recovered' | 'manual' | 'retried';
type Entry = Readonly<{id: number; event: RendererEvent; at: number}>;

/** Process-local, bounded, deliberately free of identities and napplet data. */
export function createRendererHistory() {
  let serial = 0;
  const recent: Entry[] = [];
  return {
    record(event: RendererEvent) {
      recent.unshift({id: ++serial, event, at: Date.now()});
      if (recent.length > 12) recent.pop();
    },
    snapshot(): readonly Entry[] { return recent.slice(); },
  };
}

export const rendererHistory = createRendererHistory();
