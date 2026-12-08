import type {LaunchReviewMedia} from '../napplets/launch-review-media.ts';
import {boundedPublishedTitle} from '../napplets/published-identity.ts';

export type ReviewPerson = Readonly<{name: string; avatar?: string}>;

export async function readReviewPerson(pubkey: string, media: Pick<LaunchReviewMedia, 'readProfile' | 'readAvatar'>,
  signal: AbortSignal, assertActive: () => void, show: (person: ReviewPerson) => void) {
  const live = () => {if (signal.aborted) throw Error('Profile review closed'); assertActive();};
  live();
  const profile = await media.readProfile(pubkey, signal, live);
  live();
  if (!profile) return;
  const name = boundedPublishedTitle(profile.displayName ?? '') || boundedPublishedTitle(profile.name ?? '');
  if (name) show({name});
  if (!profile.picture) return;
  const avatar = await media.readAvatar(profile.picture, signal, live);
  live();
  show({name, avatar: avatar.uri});
}
