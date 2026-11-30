import type { SharedValue } from 'react-native-reanimated';
import type { RuntimeOwner } from '../runtime/runtime-owner';
import type { NappletConsentReview } from '../napplets/first-open-consent';
import type { PublishedUpdateReview } from '../napplets/published-session';
import { PublishedLoadError } from '../napplets/loader.ts';
import { conflictsWithPublishedRevision, openNapplet, samePublishedPin, type NappletDescriptor, type Workspace } from './workspace.ts';

/** Settings only presents static copy for a known loader failure. */
export function publishedOpenFailureText(error: unknown): string {
  try {
    if (error instanceof PublishedLoadError) {
      switch (error.code) {
        case 'PUBLISHED_LOOKUP_UNAVAILABLE': return 'Hypergolic could not complete its relay lookup. Check your Lookup relays and connection, then try again.';
        case 'PUBLISHED_NOT_FOUND': return 'No matching signed publication was found on your Lookup relays. Check the address and try again.';
        case 'PUBLISHED_UNSUPPORTED_MANIFEST': return 'The signed napplet manifest uses an unsupported format.';
        case 'PUBLISHED_PIN_CONFLICT': return 'A different revision of this napplet is open or pinned. Open that card and check for an update.';
        case 'PUBLISHED_REVISION_CONFLICT': return 'Lookup returned conflicting signed revisions. Try again later.';
        case 'PUBLISHED_NO_DOWNLOAD_SERVER': return 'The signed publication lists no download server for its HTML file.';
        case 'PUBLISHED_DOWNLOAD_UNAVAILABLE': return 'Hypergolic found the signed publication but could not download the napplet file. Try again.';
        case 'PUBLISHED_HASH_MISMATCH': return 'The downloaded file does not match the hash in the signed publication.';
        case 'PUBLISHED_INVALID_HTML': return 'The downloaded file is not in a supported napplet HTML format.';
        case 'PUBLISHED_LOAD_FAILED': return 'Hypergolic could not verify the napplet. Check the address and try again.';
      }
    }
  } catch { /* Unknown errors must still use static fallback copy. */ }
  return 'The napplet could not be opened. Try again.';
}

/** Verified publication actions share workspace navigation without changing host authority. */
export function publishedSettingsActions({ runtime, blocked, getWorkspace, position, progress, change, setSettings, onBeforeClose }: {
  runtime: Pick<RuntimeOwner, 'openPublishedLink' | 'preparePublishedUpdate' | 'commitPublishedUpdate' | 'discardPublished'> | null;
  blocked: boolean; getWorkspace(): Workspace;
  position: Pick<SharedValue<number>, 'set'>; progress: Pick<SharedValue<number>, 'set'>;
  change(workspace: Workspace): void; setSettings(open: boolean): void;
  onBeforeClose?: (session: NappletDescriptor) => void;
}) {
  const commit = async (descriptor: NappletDescriptor, signal: AbortSignal, previous?: NappletDescriptor) => {
    if (!runtime) throw new Error('Published napplet unavailable');
    let transferred = false;
    try {
      if (signal.aborted || blocked) throw new Error('Published napplet cancelled');
      const workspace = getWorkspace();
      if (!previous && conflictsWithPublishedRevision(workspace, descriptor)) throw new PublishedLoadError('PUBLISHED_PIN_CONFLICT');
      if (!previous && workspace.sessions.length >= 64) throw new Error('Published napplet unavailable');
      if (previous) {
        onBeforeClose?.(previous);
        await runtime.commitPublishedUpdate(previous, descriptor, () => {
          if (signal.aborted) throw new Error('Published update cancelled');
        });
      } else change(openNapplet(workspace, descriptor));
      // A frozen or failed controller may decline the synchronous change.
      const index = getWorkspace().sessions.findIndex(session => samePublishedPin(session, descriptor));
      if (index < 0) throw new Error('Published napplet could not be added to the workspace');
      transferred = true;
      if (previous) runtime.discardPublished(previous.id);
      position.set(index);
      progress.set(0);
      setSettings(false);
    } finally {
      if (!transferred) runtime.discardPublished(descriptor.id);
    }
  };
  const openPublished = async (link: string, signal: AbortSignal, review: (request: NappletConsentReview) => Promise<boolean>) => {
    if (!runtime || blocked || signal.aborted || getWorkspace().sessions.length >= 64) throw new Error('Published napplet unavailable');
    const descriptor = await runtime.openPublishedLink(link, signal, review);
    await commit(descriptor, signal);
  };
  const checkPublishedUpdate = async (session: NappletDescriptor, signal: AbortSignal,
    reviewUpdate: (request: PublishedUpdateReview) => Promise<boolean>,
    reviewConsent: (request: NappletConsentReview) => Promise<boolean>, nearbyOnly=false) => {
    if (!runtime || blocked || signal.aborted) throw new Error('Published update unavailable');
    const descriptor = await runtime.preparePublishedUpdate(session, signal, reviewUpdate, reviewConsent,nearbyOnly);
    if (!descriptor) return false;
    await commit(descriptor, signal, session);
    return true;
  };
  return { openPublished, checkPublishedUpdate };
}
