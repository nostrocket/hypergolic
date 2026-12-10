type DisplayStore = {
  getItemAsync(key: string): Promise<string | null>;
  setItemAsync(key: string, value: string): Promise<void>;
};

const key = 'full-width-portrait';
type DisplayState = Readonly<{fullWidth: boolean; busy: boolean; error: string}>;

export function createDisplayPreferences(storage: DisplayStore) {
  const listeners = new Set<() => void>();
  let state: DisplayState = {fullWidth: false, busy: true, error: ''};
  let started = false;

  function update(next: DisplayState) {
    state = next;
    for (const listener of listeners) listener();
  }
  async function read() {
    try { update({fullWidth: await storage.getItemAsync(key) === 'on', busy: false, error: ''}); }
    catch { update({fullWidth: false, busy: false, error: 'Could not read the display setting.'}); }
  }
  return {
    getSnapshot: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      if (!started) { started = true; void read(); }
      return () => { listeners.delete(listener); };
    },
    async setFullWidth(fullWidth: boolean) {
      if (state.busy || (state.fullWidth === fullWidth && !state.error)) return;
      update({...state, busy: true, error: ''});
      try {
        await storage.setItemAsync(key, fullWidth ? 'on' : 'off');
        update({fullWidth, busy: false, error: ''});
      } catch { update({...state, busy: false, error: 'Could not save the display setting. Try again.'}); }
    },
  };
}
