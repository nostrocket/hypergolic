import {PublishedDuplicateCardsError, type PublishedUpdateReview, type PublishedUpdateStage} from '../napplets/published-session.ts';
import type {LookupMetrics} from '../napplets/interactive-lookup.ts';
import {PublishedLoadError} from '../napplets/loader.ts';
import {PublishedTransferError} from '../napplets/native-transfer.ts';
import {PublishedOpenError, publishedOpenFailureText} from '../napplets/published-open-failure.ts';
import {NappletVerificationError} from '../napplets/verified-artifact.ts';
import {ShellStorageError} from '../storage/ports.ts';
import {ReviewBusyError} from './review-slot.ts';
import {samePublishedPin, type NappletDescriptor} from './workspace.ts';

export type DisplayUpdate = Readonly<{
  pin: NappletDescriptor; checkedAt?: number; failed?: boolean; eventId?: string;
}>;

export function changedUpdateAccess(review: Pick<PublishedUpdateReview,
  'domains' | 'optionalDomains' | 'previousDomains' | 'previousOptionalDomains'>, name = (domain: string) => domain) {
  const {domains, optionalDomains, previousDomains, previousOptionalDomains} = review;
  if (!previousDomains || !previousOptionalDomains) return ['Previous access unavailable. Check all requested access below.'];
  const oldRequired = new Set(previousDomains);
  const oldOptional = new Set(previousOptionalDomains);
  const requested = new Set([...domains, ...optionalDomains]);
  const changes = [
    ['Now required', domains.filter(domain => !oldRequired.has(domain))],
    ['Now optional', optionalDomains.filter(domain => !oldOptional.has(domain))],
    ['Removed', [...previousDomains,...previousOptionalDomains].filter(domain => !requested.has(domain))],
  ] as const;
  const lines = changes.flatMap(([label, list]) => list.length ? [label + ' · ' + list.map(name).join(', ')] : []);
  return lines.length ? lines : ['No changes to requested access.'];
}

export function forInstalledPin(entries: readonly DisplayUpdate[], pin: NappletDescriptor) {
  return entries.find(item => samePublishedPin(item.pin, pin) && item.eventId && item.eventId !== pin.eventId);
}

export function checkLabel(entry: DisplayUpdate) {
  const when = entry.checkedAt ? new Date(entry.checkedAt).toLocaleString() : undefined;
  if (entry.failed) return when ? 'Check failed · Last successful check ' + when : 'Couldn’t check for updates';
  return when ? 'Last successful check ' + when : 'Not checked yet';
}

export function releaseLabels(request: Pick<PublishedUpdateReview,
  'currentRelease' | 'proposedRelease' | 'previousEventId' | 'nextEventId'>) {
  const {currentRelease, proposedRelease} = request;
  function label(release: typeof currentRelease, id:string) {
    const date = new Date((release?.publishedAt ?? NaN) * 1000);
    const published = Number.isFinite(date.getTime()) ? date.toLocaleDateString() : undefined;
    const text = release?.version ?? published ?? 'Release';
    if (release?.version && currentRelease?.version !== proposedRelease?.version) return text;
    return text + ' · ' + id.slice(0,8);
  }
  return [label(currentRelease,request.previousEventId), label(proposedRelease,request.nextEventId)] as const;
}

export const updateActivity = {
  lookup: 'Checking the signed release…',
  waiting: 'Waiting for connection…',
  review: 'Checking requested access…',
  download: 'Checking the update file…',
  staging: 'Preparing the verified update…',
  install: 'Installing the update…',
  launch: 'Opening the updated napplet…',
} satisfies Record<PublishedUpdateStage, string>;

/** An explicit retry always starts from a fresh release review. Never render transport error text. */
export function updateFailure(error: unknown, stage: PublishedUpdateStage, metrics?: LookupMetrics) {
  const issue = (where: string, text: string, retry = false) => ({where, text, retry, metrics});
  if (error instanceof PublishedDuplicateCardsError) return issue('Workspace', 'Close the extra cards for this napplet, then try again.');
  if (error instanceof PublishedOpenError) return issue('Workspace', publishedOpenFailureText(error));
  if (error instanceof ReviewBusyError) return issue('Review', 'Finish the other review, then try this update again.', true);
  if (error instanceof ShellStorageError && error.code === 'TARGET_RETAINED') {
    return issue('Saved data', 'This napplet’s saved data changed during the review. Retry to choose which copy to use.', true);
  }
  if (error instanceof ShellStorageError && error.code === 'REVOKED') {
    return issue('Review', 'This request is no longer current. Return to Home and check for updates again.');
  }
  if (error instanceof PublishedLoadError) {
    switch (error.code) {
      case 'PUBLISHED_LOOKUP_UNAVAILABLE':
        return issue('Relay lookup', 'Couldn’t reach your Lookup relays. Check your connection and relay settings, then retry.', true);
      case 'PUBLISHED_NOT_FOUND':
        return issue('Missing release', 'Your Lookup relays didn’t have the required signed release. Check your relay settings and try again.');
      case 'PUBLISHED_REVISION_CONFLICT':
        return issue('Conflicting releases', 'The signed releases conflict or changed during review. Check for updates again later.');
      case 'PUBLISHED_NO_DOWNLOAD_SERVER':
      case 'PUBLISHED_DOWNLOAD_UNAVAILABLE':
        return issue('Download', publishedOpenFailureText(error), error.code === 'PUBLISHED_DOWNLOAD_UNAVAILABLE');
      case 'PUBLISHED_LOAD_FAILED':
        return issue('Verification', 'Couldn’t verify the signed release. Check with the publisher before updating.');
      default:
        return issue('Verification', publishedOpenFailureText(error));
    }
  }
  if (error instanceof NappletVerificationError) return issue('Verification', 'Couldn’t verify the update file. Check with the publisher before updating.');
  if (error instanceof PublishedTransferError || stage === 'staging') {
    return issue('Staging', 'The file was verified but couldn’t be prepared to run. Retry to review the update again.', true);
  }
  if (stage === 'install') {
    return issue('Installation', 'Couldn’t confirm installation. Return to Home and check the installed version before trying again.');
  }
  if (stage === 'launch') return issue('Launch', 'The update installed but couldn’t open. Open the napplet from Home.');
  if (stage === 'download') return issue('Download', 'Couldn’t load the update file. Retry to review the release again.', true);
  return issue('Review', 'Couldn’t complete the update review. Return to Home and check for updates again.');
}

export type UpdateFailure = ReturnType<typeof updateFailure>;

export function updateDetails({where, metrics}: UpdateFailure) {
  const lines = ['Failed at · ' + where];
  if (metrics) {
    const ms = (value: number) => Math.round(value) + ' ms';
    lines.push('Pre-review lookup · ' + ms(metrics.elapsedMs), 'Queue · ' + ms(metrics.queueMs));
    if (metrics.connectedMs !== undefined) lines.push('First connection · ' + ms(metrics.connectedMs));
    if (metrics.firstEventMs !== undefined) lines.push('First event · ' + ms(metrics.firstEventMs));
    if (metrics.eoseMs !== undefined) lines.push('End of stored events · ' + ms(metrics.eoseMs));
    if (metrics.firstResultMs !== undefined) lines.push('First result · ' + ms(metrics.firstResultMs));
    lines.push('Peers · ' + metrics.peers, 'Attempts · ' + metrics.attempts, 'Retries · ' + metrics.retries,
      'Network changes · ' + metrics.pathChanges);
  }
  return lines.join('\n');
}
