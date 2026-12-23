import type {ProfileData} from '../identity/identity-contract.ts';
import type {LaunchReviewMedia} from '../napplets/launch-review-media.ts';
import {boundedPublishedTitle} from '../napplets/published-identity.ts';

export type ReviewPerson = Readonly<{name: string; avatar?: string; saved?: true}>;

export function profileName(profile: ProfileData): string {
  return boundedPublishedTitle(profile.displayName ?? '') || boundedPublishedTitle(profile.name ?? '');
}

export async function readReviewPerson(pubkey: string, media: Pick<LaunchReviewMedia, 'readProfile' | 'readAvatar'>,
  signal: AbortSignal, assertActive: () => void, show: (person: ReviewPerson) => void, withAvatar = true) {
  const live = () => {
    if (signal.aborted) throw Error('Profile review closed');
    assertActive();
  };
  let awaiting = true, showedPreview = false;
  live();
  const profile = await media.readProfile(pubkey, signal, live, preview => {
    if (!awaiting) return;
    try { live(); } catch { return; }
    const name = profileName(preview);
    if (name) {
      showedPreview = true;
      show({name, saved: true});
    }
  }).finally(() => { awaiting = false; });
  live();
  if (!profile) return;
  const name = profileName(profile);
  if (name || showedPreview) show({name});
  if (!withAvatar || !profile.picture) return;
  live();
  const avatar = await media.readAvatar(profile.picture, signal, live);
  live();
  show({name, avatar: avatar.uri});
}
