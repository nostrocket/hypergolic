import {PublishedDuplicateCardsError} from '../napplets/published-session.ts';
import {PublishedOpenError} from '../napplets/published-open-failure.ts';
import {pinKey} from '../shell/pins.ts';
import {conflictsWithPublishedRevision, samePublishedPin, type NappletDescriptor} from '../shell/workspace.ts';
import {ShellStorageError} from '../storage/ports.ts';
import type {WorkspaceController} from '../storage/workspace-controller.ts';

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
    if ((!pin || !samePublishedPin(pin,selected)) && (requirePin || !card || !samePublishedPin(card,selected))) {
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
