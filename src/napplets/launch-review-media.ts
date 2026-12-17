import { base64 } from '@scure/base';
import type { TrustedIdentityDataPort } from '../identity/identity-service.ts';
import type { ProfileAvatarReader } from '../identity/profile-avatar-image.ts';
import type { SQLiteModule } from '../storage/sqlite.ts';
import type { PublishedArtifactSource } from './loader.ts';
import { isLaunchIconMime, type PublishedLaunchIcon } from './verified-launch-metadata.ts';
import { artworkKey, createLaunchIconDisk, ICON_IDLE_MS, matchesArtwork, MAX_ICON_BYTES } from './launch-icon-disk.ts';
import { createLaunchIconQueue, type IconPriority } from './launch-icon-queue.ts';

type Scope = Readonly<{user: string; epoch: number; accounts?: readonly string[]; icons: readonly PublishedLaunchIcon[]}>;
export type LaunchReviewMedia = Readonly<{
  readProfile: TrustedIdentityDataPort['readProfile'];
  readAvatar: ProfileAvatarReader;
  cachedIcon?(icon: PublishedLaunchIcon): Uint8Array | undefined;
  cachedIconUri?(icon: PublishedLaunchIcon): string | undefined;
  readIcon(icon: PublishedLaunchIcon, signal: AbortSignal, priority?: IconPriority): Promise<string>;
  setIconOwner?(scope: Scope | null): void;
  closeIcons?(): Promise<void>;
}>;

const MEMORY_CHARS = 4 * 1024 * 1024;
const original = (uri: string) => base64.decode(uri.slice(uri.indexOf(',') + 1));
const sourceKey = (icon: PublishedLaunchIcon) => JSON.stringify([icon.mime, icon.hash, [...new Set(icon.serverHints)]]);

function iconMemory() {
  const entries = new Map<string,{uri: string; content: string; touched: number}>();
  let size = 0;
  function remove(key: string) {
    size -= entries.get(key)?.uri.length ?? 0;
    entries.delete(key);
  }
  function lookup(icon: PublishedLaunchIcon, refresh = false) {
    const key = sourceKey(icon), entry = entries.get(key);
    if (!entry) return;
    const now = Date.now();
    if (entry.touched > now || now - entry.touched > ICON_IDLE_MS) { remove(key); return; }
    if (refresh) {
      entries.delete(key);
      entries.set(key, {...entry,touched:now});
    }
    return entry.uri;
  }
  function remember(icon: PublishedLaunchIcon, bytes: Uint8Array) {
    const key = sourceKey(icon);
    const uri = 'data:' + icon.mime + ';base64,' + base64.encode(bytes);
    remove(key);
    entries.set(key,{uri, content:artworkKey(icon), touched:Date.now()});
    size += uri.length;
    while (size > MEMORY_CHARS || entries.size > 64) remove(entries.keys().next().value!);
    return uri;
  }
  function clear(content?: string) {
    for (const [key, value] of entries) if (!content || value.content === content) remove(key);
  }
  return {lookup, remember, clear};
}

type Disk = ReturnType<typeof createLaunchIconDisk>;
function iconOwner(disk: Disk | undefined, memory: ReturnType<typeof iconMemory>, queue: ReturnType<typeof createLaunchIconQueue>) {
  let scope: Scope | null = null;
  let pinned = new Set<string>();
  function persist(icon: PublishedLaunchIcon, bytes: Uint8Array) {
    const key = artworkKey(icon), user = scope?.user, epoch = scope?.epoch;
    if (user && pinned.has(key)) void disk?.put(user, icon, bytes,
      () => scope?.user === user && scope.epoch === epoch && pinned.has(key));
  }
  function select(next: Scope | null) {
    if (!next || next.user !== scope?.user || next.epoch !== scope?.epoch) {
      queue.cancel();
      memory.clear();
      pinned = new Set();
      scope = null;
    }
    if (!next) return;
    const keys = new Set(next.icons.map(artworkKey));
    const sameAccounts = scope?.accounts?.join() === next.accounts?.join();
    if (scope && sameAccounts && keys.size === pinned.size && [...keys].every(key => pinned.has(key))) return;
    const previous = pinned;
    scope = next;
    pinned = keys;
    for (const key of previous) {
      if (!keys.has(key)) { queue.cancel(key); memory.clear(key); }
    }
    void disk?.retain(next.user, [...keys], () => scope === next, next.accounts);
    // Promote an already-reviewed icon when the approved descriptor becomes a pin.
    for (const icon of next.icons) {
      if (previous.has(artworkKey(icon))) continue;
      const hit = memory.lookup(icon);
      if (hit) persist(icon, original(hit));
    }
  }
  return {select, persist, user: () => scope?.user, pinned: (key: string) => pinned.has(key)};
}

export function createLaunchReviewMedia(profiles: Pick<TrustedIdentityDataPort, 'readProfile'>, readAvatar: ProfileAvatarReader,
  blobs: Pick<PublishedArtifactSource, 'readHtml'>, sqlite?: SQLiteModule): LaunchReviewMedia {
  const disk = sqlite && createLaunchIconDisk(sqlite);
  const memory = iconMemory(), queue = createLaunchIconQueue();
  const owner = iconOwner(disk, memory, queue);
  let closed = false;
  async function load(icon: PublishedLaunchIcon, local: boolean, signal: AbortSignal) {
    const user = owner.user(), key = artworkKey(icon);
    const current = () => !signal.aborted && owner.user() === user && owner.pinned(key);
    const stored = user && current() ? await disk?.read(user, icon, current) : undefined;
    if (signal.aborted) throw new Error('Icon unavailable');
    if (stored && current()) return memory.remember(icon, stored);
    if (local) throw new Error('Icon unavailable');
    const bytes = await blobs.readHtml(icon.hash, icon.serverHints, MAX_ICON_BYTES, signal);
    if (signal.aborted || !matchesArtwork(icon, bytes)) throw new Error('Icon unavailable');
    owner.persist(icon, bytes);
    return memory.remember(icon, bytes);
  }
  return Object.freeze({
    readProfile: profiles.readProfile,
    readAvatar,
    setIconOwner: owner.select,
    async closeIcons() {
      closed = true;
      queue.cancel();
      memory.clear();
      await disk?.close();
      owner.select(null);
    },
    cachedIconUri: (icon: PublishedLaunchIcon) => memory.lookup(icon),
    cachedIcon(icon: PublishedLaunchIcon) {
      const hit = memory.lookup(icon);
      return hit ? original(hit) : undefined;
    },
    async readIcon(input: PublishedLaunchIcon, signal: AbortSignal, priority: IconPriority = 'review') {
      const icon = {...input, serverHints:[...new Set(input.serverHints)]};
      if (closed || signal.aborted || !isLaunchIconMime(icon.mime) || !/^[a-f0-9]{64}$/.test(icon.hash) ||
          !icon.serverHints.length || (disk && !owner.user()) ||
          (priority !== 'review' && !owner.pinned(artworkKey(icon)))) throw new Error('Icon unavailable');
      const hit = memory.lookup(icon, true);
      if (hit) return hit;
      return queue.read(sourceKey(icon), artworkKey(icon), priority, signal,
        shared => load(icon, priority === 'local', shared));
    },
  });
}
