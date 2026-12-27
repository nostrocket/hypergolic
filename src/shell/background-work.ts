import {IDLE_CHECK, type CloseCheckEvent, type CloseState} from './close-check.ts';

type HostSignal = CloseCheckEvent | {type: 'ready'; sessionId: string; generation?: string} | {type: 'error'; sessionId: string};
export type IdleAnswer = Readonly<{id: string; generation: string; state: CloseState}>;

/** Longer than either native host waits for an answer, so asking again never cuts one off. */
export const ASK_AGAIN_MS = 6_000;

/** Asks now, and again while the focused card waits for room. A lost answer must not leave it waiting for good. */
export class RepeatedAsk {
  private timer: ReturnType<typeof setTimeout> | undefined;
  private readonly ask: () => void;
  private readonly waiting: () => boolean;
  constructor(ask: () => void, waiting: () => boolean) { this.ask = ask; this.waiting = waiting; }
  run = () => {
    this.ask();
    this.stop();
    if (this.waiting()) this.timer = setTimeout(this.run, ASK_AGAIN_MS);
  };
  stop() { clearTimeout(this.timer); }
}

/** Asks each background napplet whether it has unsaved work, before room is needed.
 * An answer counts only for the native generation that gave it, and only until the card is focused again. */
export class BackgroundWork {
  private readonly generations = new Map<string, string>();
  private readonly answers = new Map<string, IdleAnswer>();
  private readonly failed = new Set<string>();
  private commands: ReadonlyMap<string, string> = new Map();
  private loaded: ReadonlySet<string> = new Set();
  private focusedId: string | null = null;
  private readonly listeners = new Set<() => void>();
  private readonly newId: () => string;
  constructor(newId: () => string) { this.newId = newId; }

  getSnapshot = () => this.commands;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
  answer(sessionId: string): IdleAnswer | null { return this.answers.get(sessionId) ?? null; }
  stopped(sessionId: string): boolean { return this.failed.has(sessionId); }

  private publish(commands: ReadonlyMap<string, string>) {
    this.commands = commands;
    for (const listener of this.listeners) listener();
  }
  private command(generation: string) { return JSON.stringify({id: IDLE_CHECK + this.newId(), generation}); }

  /** Ask every loaded background view again. Each keeps its last answer until the new one arrives. */
  follow(loaded: ReadonlySet<string>, focusedId: string | null) {
    this.loaded = loaded;
    this.focusedId = focusedId;
    for (const id of this.generations.keys()) if (!loaded.has(id)) this.generations.delete(id);
    for (const id of this.failed) if (!loaded.has(id)) this.failed.delete(id);
    for (const id of this.answers.keys()) if (!loaded.has(id) || id === focusedId) this.answers.delete(id);
    const commands = new Map<string, string>();
    for (const [id, generation] of this.generations) if (id !== focusedId) commands.set(id, this.command(generation));
    if (commands.size || this.commands.size) this.publish(commands);
  }

  /** Returns true for an answer to one of these checks, which concerns nobody else. */
  receive(event: HostSignal): boolean {
    const {sessionId} = event;
    if (event.type === 'close-check') {
      if (!event.id.startsWith(IDLE_CHECK)) return false;
      const {id, generation, state} = event;
      if (this.commands.get(sessionId) !== JSON.stringify({id, generation})) return true;
      this.answers.set(sessionId, Object.freeze({id, generation, state}));
      this.publish(new Map([...this.commands].filter(([key]) => key !== sessionId)));
      return true;
    }
    this.answers.delete(sessionId);
    this.generations.delete(sessionId);
    this.failed.delete(sessionId);
    if (event.type === 'error') this.failed.add(sessionId);
    else if (event.generation) {
      this.generations.set(sessionId, event.generation);
      if (this.loaded.has(sessionId) && sessionId !== this.focusedId) {
        this.publish(new Map(this.commands).set(sessionId, this.command(event.generation)));
      }
    }
    return false;
  }
}
