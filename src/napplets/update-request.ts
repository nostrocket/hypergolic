import type {NappletDescriptor} from '../shell/workspace.ts';
import type {SavedDataOffer} from '../storage/version-data.ts';
import type {SettingsOffer} from './settings-carry.ts';
import {PublishedLoadError} from './loader.ts';
import {isNewerPublication} from './published-identity.ts';
import {releaseDetails, type ReleaseDetails} from './update-release.ts';
import type {VerifiedNappletManifest} from './verified-artifact.ts';
import {verifiedPublicationIdentity} from './verified-publication-identity.ts';

export type PublishedUpdateReview = Readonly<{
  publisher: string; appId: string; previousEventId: string; nextEventId: string;
  legacyManifest?: true; neighborhood?: string;
  currentRelease?: ReleaseDetails; proposedRelease?: ReleaseDetails;
  previousDomains?: readonly string[]; previousOptionalDomains?: readonly string[]; changedCandidate?: true; readsMessages?: true;
  /** The new version already holds different saved data. */
  savedData?: SavedDataOffer;
  /** Absent when the current version has no saved settings. */
  settings?: SettingsOffer;
  previousVersion: string; nextVersion: string; domains: readonly string[]; optionalDomains: readonly string[];
}>;

/** Describes one newer release of the selected napplet for the person to review. */
export function updateRequest(selected: NappletDescriptor, previous: VerifiedNappletManifest, next: VerifiedNappletManifest,
  changed: boolean, {readsMessages, savedData, settings, neighborhood}: Readonly<{
    readsMessages: boolean; savedData: SavedDataOffer | undefined; settings: SettingsOffer | undefined; neighborhood: string | undefined}>): PublishedUpdateReview {
  if (!isNewerPublication(next,previous) || next.kind !== previous.kind || next.pubkey !== selected.publisher ||
      verifiedPublicationIdentity(next).appId !== selected.appId || (!neighborhood && next.created_at === previous.created_at)) {
    throw new PublishedLoadError('PUBLISHED_REVISION_CONFLICT');
  }
  return Object.freeze({publisher:selected.publisher, appId:selected.appId, previousEventId:previous.id, nextEventId:next.id,
    ...(neighborhood && {neighborhood}), ...(changed && {changedCandidate:true as const}),
    ...(savedData && {savedData}), ...(settings && {settings}),
    ...(readsMessages && {readsMessages:true as const}),
    ...(next.format === 'legacy-path' && {legacyManifest:true as const}),
    previousVersion:selected.version, nextVersion:next.aggregateHash,
    currentRelease:releaseDetails(previous), proposedRelease:releaseDetails(next),
    previousDomains:Object.freeze([...previous.requiredDomains].sort()),
    previousOptionalDomains:Object.freeze([...previous.optionalDomains].sort()),
    domains:Object.freeze([...next.requiredDomains].sort()),
    optionalDomains:Object.freeze([...next.optionalDomains].sort())});
}
