import type {NeighborLinkState} from '../neighbor/native.ts';
import type {Directory} from './nearby-model.ts';

/** One press can own at most one search. A late start after dismissal is still cancelled by exact ID. */
export function nearbyAttempt(current: () => boolean, close: (session: string) => Promise<void>, connected: () => void) {
  const controller = new AbortController();
  let owned: string | null = null;
  const isCurrent = () => !controller.signal.aborted && current();
  function cancel() {
    controller.abort();
    const session = owned;
    owned = null;
    if (session) void close(session).catch(() => {});
  }
  return {
    signal: controller.signal,
    isCurrent, cancel,
    claim(session: string) {
      owned = session;
      if (!isCurrent()) cancel();
    },
    owns(session: string) { return owned === session; },
    finish(directory: Directory, link: NeighborLinkState) {
      if (owned !== link.session || !isCurrent() || !routeReady(directory, link)) return;
      owned = null;
      connected();
    },
  };
}
export type NearbyAttempt = ReturnType<typeof nearbyAttempt>;

/** A native connection precedes the verified catalog notification consumed by the guest. */
export function routeReady(directory: Directory, link: NeighborLinkState): boolean {
  return directory.nearbyEnabled && directory.proximityAvailable && link.phase === 'connected' &&
    !!link.session && !!link.peerKey &&
    directory.peers.some(peer => peer.session === link.session && peer.peerKey === link.peerKey && peer.link === 'proximity');
}
