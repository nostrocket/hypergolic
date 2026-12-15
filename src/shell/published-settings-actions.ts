import type { SharedValue } from 'react-native-reanimated';
import type { RuntimeOwner } from '../runtime/runtime-owner';
import type { NappletConsentReview } from '../napplets/first-open-consent';
import type { PublishedUpdateProgress, PublishedUpdateReview } from '../napplets/published-session';
import { PublishedLoadError } from '../napplets/loader.ts';
import { PublishedOpenError } from '../napplets/published-open-failure.ts';
import { conflictsWithPublishedRevision, openNapplet, samePublishedPin, type NappletDescriptor, type Workspace } from './workspace.ts';

export { publishedOpenFailureText } from '../napplets/published-open-failure.ts';

/** Verified publication actions share workspace navigation without changing host authority. */
export function publishedSettingsActions({ runtime, blocked, getWorkspace, position, progress, change, setSettings, onBeforeClose }: {
  runtime: Pick<RuntimeOwner, 'openPublishedLink' | 'preparePublishedUpdate' | 'commitPublishedUpdate' | 'discardPublished'> | null;
  blocked: boolean; getWorkspace(): Workspace;
  position: Pick<SharedValue<number>, 'set'>; progress: Pick<SharedValue<number>, 'set'>;
  change(workspace: Workspace): void; setSettings(open: boolean): void;
  onBeforeClose?: (session: NappletDescriptor) => void;
}) {
  const commit = async (descriptor: NappletDescriptor, signal: AbortSignal, previous?: NappletDescriptor, onProgress?: PublishedUpdateProgress) => {
    if (!runtime) throw new PublishedOpenError('unavailable');
    let transferred = false;
    try {
      if (signal.aborted || blocked) throw new Error('Published napplet cancelled');
      const workspace = getWorkspace();
      if (!previous && conflictsWithPublishedRevision(workspace, descriptor)) throw new PublishedLoadError('PUBLISHED_PIN_CONFLICT');
      if (!previous && workspace.sessions.length >= 64) throw new PublishedOpenError('capacity');
      const oldCard = previous && workspace.sessions.find(item => item.source === 'published' &&
        item.publisher === previous.publisher && item.appId === previous.appId);
      if (previous) {
        onProgress?.('install');
        await runtime.commitPublishedUpdate(previous, descriptor, () => {
          if (signal.aborted) throw new Error('Published update cancelled');
        });
      } else change(openNapplet(workspace, descriptor));
      // A frozen or failed controller may decline the synchronous change.
      const index = getWorkspace().sessions.findIndex(session => samePublishedPin(session, descriptor));
      if (index < 0) throw new PublishedOpenError('workspace');
      transferred = true;
      onProgress?.('launch');
      if (oldCard) {
        onBeforeClose?.(oldCard);
        runtime.discardPublished(oldCard.id);
      }
      position.set(index);
      progress.set(0);
      setSettings(false);
    } finally {
      if (!transferred) runtime.discardPublished(descriptor.id);
    }
  };
  const openPublished = async (link: string, signal: AbortSignal, review: (request: NappletConsentReview) => Promise<boolean>, packagedEventId?: string, waiting?: (value:boolean)=>void) => {
    if (!runtime || blocked || signal.aborted) throw new PublishedOpenError('unavailable');
    if (getWorkspace().sessions.length >= 64) throw new PublishedOpenError('capacity');
    const descriptor = await runtime.openPublishedLink(link, signal, review, packagedEventId, waiting);
    await commit(descriptor, signal);
  };
  const checkPublishedUpdate = async (session: NappletDescriptor, signal: AbortSignal,
    reviewUpdate: (request: PublishedUpdateReview) => Promise<boolean>,
    reviewConsent: (request: NappletConsentReview) => Promise<boolean>, nearbyOnly=false,
    source?: 'home' | 'discover', expectedEventId?: string, onProgress?: PublishedUpdateProgress) => {
    if (!runtime || blocked || signal.aborted) throw new Error('Published update unavailable');
    const descriptor = await runtime.preparePublishedUpdate(session, signal, reviewUpdate, reviewConsent,nearbyOnly,source,expectedEventId,onProgress);
    if (!descriptor) return false;
    await commit(descriptor, signal, session, onProgress);
    return true;
  };
  return { openPublished, checkPublishedUpdate };
}
