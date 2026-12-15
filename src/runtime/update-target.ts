import {PublishedDuplicateCardsError} from '../napplets/published-session.ts';
import {PublishedOpenError} from '../napplets/published-open-failure.ts';
import {pinKey} from '../shell/pins.ts';
import {conflictsWithPublishedRevision, samePublishedPin, type NappletDescriptor} from '../shell/workspace.ts';
import {ShellStorageError, type TrustedUser} from '../storage/ports.ts';
import type {ShellDatabase} from '../storage/database.ts';
import type {WorkspaceController} from '../storage/workspace-controller.ts';

/** A pending review cannot follow a new account, changed Lookup policy, grant or badge. */
export function watchHomeUpdate(database: ShellDatabase, account: TrustedUser, pin: NappletDescriptor,
  lookupRelays: () => readonly string[], badge: () => string | undefined) {
  const destinations = JSON.stringify(lookupRelays());
  const expected = badge();
  let changed = false;
  const unwatch = database.observeAppAuthority?.(owner => {
    if (owner.user === account.user && owner.publisher === pin.publisher && owner.appId === pin.appId) changed = true;
  });
  return {
    assertActive() {
      account.assertActive();
      if (changed || destinations !== JSON.stringify(lookupRelays()) || expected !== badge()) throw new ShellStorageError('REVOKED');
    },
    // Commit checks the grant revision atomically and emits its own authority change.
    stop() { unwatch?.(); },
  };
}

/** Keep the exact original Home pin and card alive through review, staging and commit. */
export function captureUpdateTarget(controller: WorkspaceController, selected: NappletDescriptor,
  requirePin: boolean, signal: AbortSignal, active?: () => void) {
  function read() {
    active?.();
    const {workspace, error} = controller.getSnapshot();
    if (signal.aborted || error || selected.source !== 'published' || conflictsWithPublishedRevision(workspace,selected)) {
      throw new ShellStorageError('REVOKED');
    }
    const same = (item: NappletDescriptor) => pinKey(item) === pinKey(selected);
    const pin = workspace.pins?.find(same);
    const cards = workspace.sessions.filter(same);
    if (cards.length > 1) throw new PublishedDuplicateCardsError();
    const card = cards[0];
    if (requirePin ? pin !== selected : (!pin || !samePublishedPin(pin,selected)) && (!card || !samePublishedPin(card,selected))) {
      throw new ShellStorageError('REVOKED');
    }
    if (!card && workspace.sessions.length >= 64) throw new PublishedOpenError('capacity');
    return {pin,card};
  }
  const {pin,card} = read();
  return {selected, previous:card ?? selected, assertActive() {
    const current = read();
    if (current.pin !== pin || current.card !== card) throw new ShellStorageError('REVOKED');
  }};
}
