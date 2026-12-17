export type IconPriority = 'visible' | 'local' | 'resident' | 'hidden';
export type HomeArtwork = ReturnType<typeof createHomeArtwork>;

// Row height varies with wrapping, accessibility type and orientation. Use the
// measured grid instead of estimating visibility from a fixed number of pins.
export function createHomeArtwork() {
  const positions = new Map<string, number>();
  const listeners = new Set<() => void>();
  let height = 0, scroll = 0, gridTop = 0, next = Infinity;
  let idle: ReturnType<typeof setTimeout> | undefined;
  const notify = () => { for (const listener of listeners) listener(); };
  function changed() {
    clearTimeout(idle);
    next = Infinity;
    notify();
    if (!height || !positions.size) return;
    idle = setTimeout(() => {
      for (const top of positions.values()) {
        if (gridTop + top >= scroll + height) next = Math.min(next, top);
      }
      notify();
    }, 150);
  }
  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    viewport(y: number, h: number) {
      if (scroll === y && height === h) return;
      scroll = y;
      height = h;
      changed();
    },
    resize(h: number) {
      if (height === h) return;
      height = h;
      changed();
    },
    grid(y: number) {
      if (gridTop === y) return;
      gridTop = y;
      changed();
    },
    measure(key: string, top: number) {
      if (positions.get(key) === top) return;
      positions.set(key, top);
      changed();
    },
    remove(key: string) {
      if (positions.delete(key)) changed();
    },
    priority(key: string, initial = true): IconPriority {
      const top = positions.get(key);
      if (!height || top === undefined) return initial ? 'resident' : 'hidden';
      const y = top + gridTop;
      if (y < scroll + height && y + 60 > scroll) return 'visible';
      return top === next ? 'local' : 'hidden';
    },
    dispose() {
      clearTimeout(idle);
      positions.clear();
      listeners.clear();
    },
  };
}
