import { useCallback } from 'react';
import { AccessibilityInfo } from 'react-native';
import type { SharedValue } from 'react-native-reanimated';
import { isPinned, pinnedNapplets, pinKey, pinNapplet, restoreHomePin, showHome, unpinNapplet, type RemovedHomePin } from './pins';
import { clearRecentlyClosed } from './recently-closed';
import { openNapplet, type NappletDescriptor, type Workspace } from './workspace';

export function useHomeNavigation({dismissForNavigation, blocked, busyRef, closeChecks, current, clearMenu, change, progress, focusSession, discover}: {
  dismissForNavigation(): void; blocked: boolean; busyRef: {current: boolean}; closeChecks: {isPending(): boolean}; current: {current: Workspace};
  clearMenu(): void; change(state: Workspace): void; progress: SharedValue<number>;
  focusSession(id: string): void; discover(): void;
}) {
  const openHome = useCallback(() => {
    if (blocked || busyRef.current || closeChecks.isPending()) return;
    dismissForNavigation(); clearMenu(); change(showHome(current.current)); progress.set(1);
    AccessibilityInfo.announceForAccessibility('Home');
  }, [blocked, busyRef, change, clearMenu, closeChecks, current, dismissForNavigation, progress]);
  const openPin = (pin: NappletDescriptor) => {
    if (blocked) return;
    if (pin.source === 'bundled' && pin.appId === 'napplet-discovery') { discover(); return; }
    const existing = current.current.sessions.find(session => pinKey(session) === pinKey(pin));
    if (existing) { focusSession(existing.id); return; }
    if (current.current.sessions.length >= 64) { AccessibilityInfo.announceForAccessibility('Close a napplet before opening another.'); return; }
    change(openNapplet(current.current, pin));
  };
  const togglePin = (pin: NappletDescriptor) => {
    if (blocked) return;
    try {
      const removing = isPinned(current.current, pin);
      change(removing ? unpinNapplet(current.current, pin) : pinNapplet(current.current, pin));
      AccessibilityInfo.announceForAccessibility(removing ? 'Unpinned from Home' : 'Pinned to Home'); clearMenu();
    } catch { AccessibilityInfo.announceForAccessibility('Your Home is full. Unpin a napplet first.'); }
  };
  const unpin = (item: NappletDescriptor): RemovedHomePin | undefined => {
    if (blocked) return;
    const state = current.current;
    const pins = pinnedNapplets(state);
    const index = pins.findIndex(pin => pinKey(pin) === pinKey(item));
    if (index < 0) return;
    change(unpinNapplet(state, pins[index]));
    return {pin: pins[index], index};
  };
  const undoUnpin = (removed: RemovedHomePin): boolean => {
    if (blocked) return false;
    try {
      change(restoreHomePin(current.current, removed));
      return true;
    } catch {
      AccessibilityInfo.announceForAccessibility('Your Home is full. Unpin a napplet first.');
      return false;
    }
  };
  const clearClosed = () => {
    if (blocked) return;
    change(clearRecentlyClosed(current.current));
    AccessibilityInfo.announceForAccessibility('Recently closed cleared');
  };
  return {clearClosed, openHome, openPin, togglePin, unpin, undoUnpin};
}
