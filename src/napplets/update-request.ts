import type {NappletDescriptor} from '../shell/workspace.ts';
import {PublishedLoadError} from './loader.ts';
import {isNewerPublication} from './published-identity.ts';
import type {PublishedUpdateReview} from './published-session.ts';
import {releaseDetails} from './update-release.ts';
import type {VerifiedNappletManifest} from './verified-artifact.ts';
import {verifiedPublicationIdentity} from './verified-publication-identity.ts';

/** Describes one newer release of the selected napplet for the person to review. */
export function updateRequest(selected: NappletDescriptor, previous: VerifiedNappletManifest, next: VerifiedNappletManifest,
  changed: boolean, readsMessages: boolean, neighborhood?: string): PublishedUpdateReview {
  if (!isNewerPublication(next,previous) || next.kind !== previous.kind || next.pubkey !== selected.publisher ||
      verifiedPublicationIdentity(next).appId !== selected.appId || (!neighborhood && next.created_at === previous.created_at)) {
    throw new PublishedLoadError('PUBLISHED_REVISION_CONFLICT');
  }
  return Object.freeze({publisher:selected.publisher, appId:selected.appId, previousEventId:previous.id, nextEventId:next.id,
    ...(neighborhood && {neighborhood}), ...(changed && {changedCandidate:true as const}),
    ...(readsMessages && {readsMessages:true as const}),
    ...(next.format === 'legacy-path' && {legacyManifest:true as const}),
    previousVersion:selected.version, nextVersion:next.aggregateHash,
    currentRelease:releaseDetails(previous), proposedRelease:releaseDetails(next),
    previousDomains:Object.freeze([...previous.requiredDomains].sort()),
    previousOptionalDomains:Object.freeze([...previous.optionalDomains].sort()),
    domains:Object.freeze([...next.requiredDomains].sort()),
    optionalDomains:Object.freeze([...next.optionalDomains].sort())});
}
