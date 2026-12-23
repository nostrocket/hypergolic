import type {NappletDescriptor} from '../shell/workspace.ts';
import type {AppStorageControl, ShellDatabase} from '../storage/database.ts';
import type {TrustedApp} from '../storage/ports.ts';
import type {SavedDataOffer} from '../storage/version-data.ts';
import {consentReview, type NappletConsentReview} from './first-open-consent.ts';
import type {VerifiedNappletArtifact} from './verified-artifact.ts';

/** `true` accepts the review and keeps the latest saved data. `ownData` uses what the opened version already holds. */
export type ReviewAnswer = boolean | Readonly<{ownData: true}>;
export type ConsentReview = (request: NappletConsentReview) => Promise<ReviewAnswer>;

export const reviewAnswer = (allow: boolean, ownData?: boolean): ReviewAnswer => allow && ownData ? {ownData: true} : allow;
export const accepted = (answer: unknown): boolean => answer === true || wantsOwnData(answer);
export function wantsOwnData(answer: unknown): boolean {
  return typeof answer === 'object' && answer !== null && 'ownData' in answer && answer.ownData === true;
}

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
      if (!domains.includes('storage')) return;
      const control = database.bindApp(owner);
      try { await control.port.selectOpened(aggregateHash, offer && !own ? offer.from : null, {signal}); }
      finally { control.revoke(); }
    },
  };
}

export async function offerForUpdate(database: ShellDatabase, owner: TrustedApp, selected: NappletDescriptor, target: string, signal: AbortSignal) {
  const control = database.bindApp(owner);
  try { return await control.port.updateOffer({from: selected.version, target, previousCard: selected.id}, {signal}) ?? undefined; }
  finally { control.revoke(); }
}
