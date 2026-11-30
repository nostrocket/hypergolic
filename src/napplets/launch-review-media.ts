import { base64 } from '@scure/base';
import type { TrustedIdentityDataPort } from '../identity/identity-service.ts';
import type { ProfileAvatarReader } from '../identity/profile-avatar-image.ts';
import { classifyResourceBytes } from '../resources/resource-mime.ts';
import type { PublishedArtifactSource } from './loader.ts';
import { isLaunchIconMime, type PublishedLaunchIcon } from './verified-launch-metadata.ts';

export type LaunchReviewMedia = Readonly<{
  readProfile: TrustedIdentityDataPort['readProfile'];
  readAvatar: ProfileAvatarReader;
  cachedIcon?(icon: PublishedLaunchIcon): Uint8Array|undefined;
  readIcon(icon: PublishedLaunchIcon, signal: AbortSignal): Promise<string>;
}>;

const MAX_ICON_BYTES = 768 * 1024;

export function createLaunchReviewMedia(profiles: Pick<TrustedIdentityDataPort, 'readProfile'>, readAvatar: ProfileAvatarReader,
  blobs: Pick<PublishedArtifactSource, 'readHtml'>): LaunchReviewMedia {
  // Each URI is bounded by MAX_ICON_BYTES. Retain at most eight per identity owner.
  const icons = new Map<string, string>();
  return Object.freeze({
    readProfile: profiles.readProfile,
    readAvatar,
    cachedIcon(icon: PublishedLaunchIcon) {
      const key = JSON.stringify([icon.mime, icon.hash, [...new Set(icon.serverHints)]]);
      const uri = icons.get(key);
      return uri ? base64.decode(uri.slice(uri.indexOf(',') + 1)) : undefined;
    },
    async readIcon(icon: PublishedLaunchIcon, signal: AbortSignal) {
      if (signal.aborted || !isLaunchIconMime(icon.mime) || !icon.serverHints.length) throw new Error('Icon unavailable');
      const mirrors = [...new Set(icon.serverHints)];
      const key = JSON.stringify([icon.mime, icon.hash, mirrors]);
      const hit = icons.get(key);
      if (hit) {
        icons.delete(key);
        icons.set(key, hit);
        return hit;
      }
      // The published transport bounds the read and verifies the signed Blossom hash.
      const bytes = await blobs.readHtml(icon.hash, mirrors, MAX_ICON_BYTES, signal);
      if (signal.aborted || classifyResourceBytes(bytes) !== icon.mime) throw new Error('Icon unavailable');
      const uri = `data:${icon.mime};base64,${base64.encode(bytes)}`;
      icons.set(key, uri);
      if (icons.size > 8) icons.delete(icons.keys().next().value!);
      return uri;
    },
  });
}
