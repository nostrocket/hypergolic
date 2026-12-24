import {authorityEvents} from '../runtime/authority-events.ts';
import type {NativeRegistration} from '../runtime/capability-protocol.ts';

export interface NeighborChoice {id: string; name: string; selected: boolean}
export interface NeighborPrompt {
  title: string; description: string; action: string; choices?: readonly NeighborChoice[];
}
type Pending = NeighborPrompt & {
  id: string; origin: NativeRegistration; app: string;
  finish(selected: readonly string[] | null): void;
};
let current: Pending | null = null;
let sequence = 0;
const observers = new Set<() => void>();
function changed() { for (const observer of observers) observer(); }

export const neighborReview = {
  snapshot: () => current,
  subscribe(observer: () => void) { observers.add(observer); return () => { observers.delete(observer); }; },
  ask(origin: NativeRegistration, app: string, prompt: NeighborPrompt, active: () => void): Promise<readonly string[] | null> {
    active();
    if (current) return Promise.reject(Error('denied'));
    return new Promise(resolve => {
      const deadline = setTimeout(() => finish(null), 22_000);
      const unwatch = authorityEvents.watch(() => { try { active(); } catch { finish(null); } });
      function finish(selected: readonly string[] | null) {
        if (current?.finish !== finish) return;
        clearTimeout(deadline); unwatch();
        current = null;
        changed();
        try { active(); resolve(selected); } catch { resolve(null); }
      }
      current = {...prompt, app, origin, id: String(++sequence), finish};
      changed();
    });
  },
};
