import type { NappletDescriptor, Workspace } from './workspace.ts';

/** Entering a card through normal workspace navigation starts a new path. */
export function clearIntentTrail(state: Workspace): Workspace {
  if (!state.intentTrail) return state;
  const {intentTrail: _trail, ...rest} = state;
  return rest;
}

export function intentCaller(state: Workspace): NappletDescriptor | undefined {
  const trail = state.intentTrail;
  if (!trail || trail.length < 2 || state.home || state.overview || trail.at(-1) !== state.focusedId) return;
  return state.sessions.find(session => session.id === trail.at(-2));
}

/** Carry reversibly focused handoffs only when their reviewed origin still owns the foreground. */
export function recordIntentFocus(before: Workspace, next: Workspace, source: string, target: string): Workspace {
  if (before.home || before.overview || before.focusedId !== source || next.focusedId !== target ||
      !before.sessions.some(item => item.id === source) || !next.sessions.some(item => item.id === target)) return next;
  if (source === target) return before.intentTrail ? {...next, intentTrail: before.intentTrail} : clearIntentTrail(next);
  const path = intentCaller(before) ? before.intentTrail! : [source];
  const prior = path.indexOf(target);
  const trail = prior < 0 ? [...path, target] : path.slice(0, prior + 1);
  return trail.length > 1 ? {...next, intentTrail: Object.freeze(trail)} : clearIntentTrail(next);
}

export function returnFromIntent(state: Workspace): Workspace {
  const source = intentCaller(state);
  if (!source) return state;
  const next = {...clearIntentTrail(state), focusedId: source.id};
  const remaining = state.intentTrail!.slice(0, -1);
  return remaining.length > 1 ? {...next, intentTrail: Object.freeze(remaining)} : next;
}
