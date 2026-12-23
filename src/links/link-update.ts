import {accepted, reviewAnswer} from '../napplets/saved-data-offer.ts';
import {PublishedLoadError} from '../napplets/loader.ts';
import type {VerifiedNappletArtifact} from '../napplets/verified-artifact.ts';
import type {NativeRegistration} from '../runtime/capability-protocol.ts';
import type {RuntimeOwner} from '../runtime/runtime-owner.ts';
import type {RoutingReviewRequest, RoutingReviewService} from '../routing/routing-review.ts';
import {samePublishedPin, type NappletDescriptor} from '../shell/workspace.ts';
import type {WorkspaceController} from '../storage/workspace-controller.ts';

export type LinkUpdateRuntime = Partial<Pick<RuntimeOwner, 'prepareLinkUpdate' | 'commitPublishedUpdate'>>;
export type LinkUpdateAttempt = {declined: boolean; installing?: NappletDescriptor; target: NappletDescriptor | null};
interface UpdateLink {
  runtime: LinkUpdateRuntime & Pick<RuntimeOwner, 'discardPublished'>;
  origin: NativeRegistration; source: NappletDescriptor; workspace: WorkspaceController;
  artifact: VerifiedNappletArtifact; signal: AbortSignal; active(): void;
  beforeClose?(id: string): void; reviews: RoutingReviewService;
  attempt: LinkUpdateAttempt;
}

/** The original Link request owns both reviews. A lookup by itself cannot install an update. */
export async function updateFromLink(options: UpdateLink) {
  const {runtime, artifact, origin, source, workspace, signal, active, reviews, attempt} = options;
  const state = workspace.getSnapshot().workspace;
  const {manifest} = artifact;
  const identifier = manifest.tags.find(tag => tag[0] === 'd')?.[1];
  const match = (session: NappletDescriptor) => session.source === 'published' &&
    session.publisher === manifest.pubkey && session.appId === identifier;
  const oldCard = state.sessions.find(match);
  const session = state.pins?.find(match) ?? oldCard;
  if (!session || oldCard?.id === source.id || !runtime.prepareLinkUpdate || !runtime.commitPublishedUpdate) {
    throw new PublishedLoadError('PUBLISHED_PIN_CONFLICT');
  }
  const ask = async (request: RoutingReviewRequest) => {
    active();
    const answer = await reviews.ask(Object.freeze(request),active,()=>true);
    active();
    attempt.declined = !answer.allow;
    return reviewAnswer(answer.allow, answer.ownData, answer.keepSecrets);
  };
  const approved = new Set<string>();
  const next = await runtime.prepareLinkUpdate(session, artifact, signal, active,
    async update => {
      approved.clear();
      if (update.publisher !== session.publisher || update.appId !== session.appId || update.previousEventId !== session.eventId) return false;
      const answer = await ask({kind:'published-update',origin,session,update});
      if (accepted(answer)) approved.add(update.nextEventId + ':' + update.nextVersion);
      return answer;
    },
    consent => ask({kind:'permissions',origin,consent}), origin.domains.includes('relay'));
  if (!next) {
    if (attempt.declined) return null;
    throw new PublishedLoadError('PUBLISHED_PIN_CONFLICT');
  }
  let committed = false;
  try {
    active();
    if (!match(next) || !approved.has(next.eventId + ':' + next.version)) {
      throw new PublishedLoadError('PUBLISHED_REVISION_CONFLICT');
    }
    attempt.installing = next;
    await runtime.commitPublishedUpdate(session, next, active);
    if (!workspace.getSnapshot().workspace.sessions.some(item => samePublishedPin(item,next))) throw new PublishedLoadError();
    committed = true;
    attempt.target = next;
    if (oldCard) {
      options.beforeClose?.(oldCard.id);
      runtime.discardPublished(oldCard.id);
    }
    return next;
  } finally {
    delete attempt.installing;
    if (!committed) runtime.discardPublished(next.id);
  }
}
