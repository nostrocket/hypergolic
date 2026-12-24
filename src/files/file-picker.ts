import {authorityEvents} from '../runtime/authority-events.ts';

export const DEVICE_FILE = Symbol('device file');
type Selection = string | string[] | typeof DEVICE_FILE | null;
export interface FileChoice {
  readonly app: string;
  readonly deviceFiles: boolean;
  readonly save: boolean;
  readonly directory?: boolean;
  readonly multiple?: boolean;
  readonly names: readonly string[];
  readonly suggestedName: string;
}
type Choice = FileChoice & { readonly finish: (name: Selection) => void };
let current: Choice | null = null;
const observers = new Set<() => void>();
function notify() { for (const update of observers) update(); }
export const filePicker = {
  snapshot: () => current,
  subscribe(update: () => void) { observers.add(update); return () => { observers.delete(update); }; },
  choose(choice: FileChoice, active: () => void): Promise<Selection> {
    active();
    if (current) return Promise.resolve(null);
    return new Promise(resolve => {
      const unwatch = authorityEvents.watch(() => { try { active(); } catch { finish(null); } });
      const deadline = setTimeout(() => finish(null),choice.deviceFiles ? 115_000 : 22_000);
      function finish(name: Selection) {
        if (current?.finish !== finish) return;
        unwatch(); clearTimeout(deadline);
        current = null;
        notify();
        try { active(); resolve(name); } catch { resolve(null); }
      }
      current = {...choice,finish};
      notify();
    });
  },
};
