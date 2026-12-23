import type {NappletDescriptor} from '../shell/workspace.ts';
import type {AppStorageControl, ShellDatabase} from '../storage/database.ts';
import type {TrustedApp} from '../storage/ports.ts';
import type {SavedDataChoice, SavedDataOffer} from '../storage/version-data.ts';
import type {ConfigStore} from '../presentation/config-store.ts';
import {consentReview, type NappletConsentReview} from './first-open-consent.ts';
import {settingsOffer, type SettingsCarry} from './settings-carry.ts';
import type {PublishedUpdateReview} from './update-request.ts';
import type {VerifiedNappletArtifact, VerifiedNappletManifest} from './verified-artifact.ts';

/** `true` accepts the review and keeps the latest saved data. `ownData` uses what the opened version already holds.
 * `keepSecrets` also carries the listed saved secrets to the new version. */
export type ReviewAnswer = boolean | Readonly<{ownData?: true; keepSecrets?: true}>;
export type ConsentReview = (request: NappletConsentReview) => Promise<ReviewAnswer>;

export const reviewAnswer = (allow: boolean, ownData?: boolean, keepSecrets?: boolean): ReviewAnswer =>
  allow && (ownData || keepSecrets) ? {...(ownData && {ownData: true}), ...(keepSecrets && {keepSecrets: true})} : allow;
const chose = (answer: unknown, choice: 'ownData' | 'keepSecrets'): boolean =>
  typeof answer === 'object' && answer !== null && (answer as Record<string, unknown>)[choice] === true;
export const wantsOwnData = (answer: unknown): boolean => chose(answer, 'ownData');
export const wantsSecrets = (answer: unknown): boolean => chose(answer, 'keepSecrets');
export const accepted = (answer: unknown): boolean => answer === true || wantsOwnData(answer) || wantsSecrets(answer);

/** Asks once which saved data a version opens with, inside the access review when there is one. */
export async function offerSavedData(storage: Pick<AppStorageControl, 'openingOffer'>, artifact: VerifiedNappletArtifact, user: string,
  {reopening, signal}: {reopening: boolean; signal: AbortSignal}) {
  const {aggregateHash, manifest} = artifact;
  const usesStorage = manifest.requiredDomains.includes('storage') || manifest.optionalDomains.includes('storage');
  const offer: SavedDataOffer | null = usesStorage ? await storage.openingOffer(aggregateHash, reopening, {signal}) : null;
  let asked = false, own = false;
  const answered = (answer: unknown) => { asked = true; own = wantsOwnData(answer); return accepted(answer); };
  return {
    offer, answered,
    ask: (review: ConsentReview) => async (request: NappletConsentReview) =>
      answered(await review(offer ? Object.freeze({...request, savedData: offer}) : request)),
    /** Saved access needs no review of its own, so the data question stands alone. */
    async confirm(review: ConsentReview) {
      if (!offer || asked) return true;
      return this.ask(review)({...consentReview(artifact, user), accessGranted: true});
    },
    async settle(database: ShellDatabase, owner: TrustedApp, domains: readonly string[]) {
      const control = database.bindApp(owner);
      try {
        if (domains.includes('storage')) await control.port.selectOpened(aggregateHash, offer && !own ? offer.from : null, {signal});
        else if (domains.includes('config')) await control.port.recordVersion(aggregateHash, {signal});
      }
      finally { control.revoke(); }
    },
  };
}

/** What an accepted update brings along. */
export type UpdateCarry = Readonly<{savedData?: SavedDataChoice | undefined; settings?: SettingsCarry | undefined}>;

export async function offerForUpdate({database, settings}: {database: ShellDatabase; settings?: ConfigStore | undefined}, owner: TrustedApp,
  selected: NappletDescriptor, {previous, next, signal}: {previous: VerifiedNappletManifest; next: VerifiedNappletManifest; signal: AbortSignal}) {
  const control = database.bindApp(owner);
  try {
    const savedData = await control.port.updateOffer({from: selected.version, target: next.aggregateHash, previousCard: selected.id}, {signal}) ?? undefined;
    return {savedData, settings: await settingsOffer(settings, owner, previous, next)};
  } finally { control.revoke(); }
}

export function carryFor({savedData, settings}: Pick<PublishedUpdateReview, 'savedData' | 'settings'>, answer: ReviewAnswer): UpdateCarry {
  return {
    ...(savedData && {savedData: wantsOwnData(answer) ? 'own' : 'latest'}),
    ...(settings && settings !== 'unreadable' && {settings: {secrets: wantsSecrets(answer) ? settings.secrets : []}}),
  };
}
