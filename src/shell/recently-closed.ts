import {pinKey, pinnedNapplets} from './pins.ts';
import type {NappletDescriptor, Workspace} from './workspace.ts';

export const MAX_CLOSED = 5;
/** Newest first. An app that is open or on Home is left out, so an entry never competes with a newer revision. */
export function recentlyClosed(state: Workspace): readonly NappletDescriptor[] {
  const seen = new Set([...state.sessions, ...pinnedNapplets(state)].map(pinKey));
  return (state.closed ?? []).filter(item => {
    const key = pinKey(item);
    if (item.source !== 'published' || seen.has(key)) return false;
    seen.add(key);
    return true;
  }).slice(0, MAX_CLOSED);
}
/** An empty list is left out, as in the saved form. */
export function withClosed(state: Workspace, items: readonly NappletDescriptor[]): Workspace {
  const {closed: _previous, ...rest} = state;
  const closed = recentlyClosed({...rest, closed: items});
  return closed.length ? {...rest, closed} : rest;
}
/** Clears the list only. Saved strings and access are untouched. */
export function clearRecentlyClosed(state: Workspace): Workspace { return withClosed(state, []); }
