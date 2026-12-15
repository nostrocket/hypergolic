import {createInteractiveLookup} from './interactive-lookup.ts';
import { downloadPublishedArtifact, PublishedLoadError, resolvePublishedManifest, type PublishedLoadOptions } from './loader.ts';
import { verifiedPublicationIdentity } from './verified-publication-identity.ts';
import { assertVerifiedArtifact, retainPublishedArtifact, releasePublishedArtifact, type VerifiedNappletArtifact, type VerifiedNappletManifest } from './verified-artifact.ts';

export class ReviewedRevisionChanged extends Error {
  constructor() { super('The reviewed publication changed'); }
}

type Authority = { user: string; epoch: number; assertActive(): void };
type ReadCache = (authority: Authority, publisher: string, appId: string, eventId: string,
  signal: AbortSignal, assertActive: () => void) => Promise<VerifiedNappletArtifact | null>;
type ReadResult = {artifact: VerifiedNappletArtifact; fromCache: boolean};
type Flight = {controller: AbortController; consumers: number; result: Promise<ReadResult>};

function revisionKey(authority: Authority, manifest: VerifiedNappletManifest): string {
  return JSON.stringify([authority.user, authority.epoch, manifest.pubkey, verifiedPublicationIdentity(manifest).appId,
    manifest.eventId, manifest.expectedHtmlHash, manifest.aggregateHash]);
}

function matches(artifact: VerifiedNappletArtifact, manifest: VerifiedNappletManifest): boolean {
  assertVerifiedArtifact(artifact);
  return artifact.manifest.pubkey === manifest.pubkey && artifact.manifest.eventId === manifest.eventId &&
    verifiedPublicationIdentity(artifact.manifest).appId === verifiedPublicationIdentity(manifest).appId &&
    artifact.htmlHash === manifest.expectedHtmlHash && artifact.aggregateHash === manifest.aggregateHash;
}

/** A cancelled catalog request cannot receive a result or cancel a concurrent Settings request. */
function subscribe(flight: Flight, signal: AbortSignal, retire: () => void): Promise<ReadResult> {
  flight.consumers++;
  return new Promise((resolve, reject) => {
    let done = false;
    function leave(): boolean {
      if (done) return false;
      done = true;
      signal.removeEventListener('abort', abort);
      if (--flight.consumers === 0) retire();
      return true;
    }
    function abort(): void { if (leave()) reject(new PublishedLoadError()); }
    signal.addEventListener('abort', abort, {once: true});
    if (signal.aborted) abort();
    flight.result.then(value => {
      if (done) return;
      try {
        const artifact = retainPublishedArtifact(value.artifact);
        leave();
        resolve({artifact, fromCache: value.fromCache});
      } catch (error) { leave(); reject(error); }
    }, error => { if (leave()) reject(error); });
  });
}

export function createPublishedRevisionReads(readCache: ReadCache) {
  const flights = new Map<string, Flight>();
  const verifiedCacheReads = new WeakMap<VerifiedNappletArtifact, {user: string; epoch: number}>();
  function wasCached(authority: Authority, artifact: VerifiedNappletArtifact) {
    const origin = verifiedCacheReads.get(artifact);
    return origin?.user === authority.user && origin.epoch === authority.epoch;
  }
  function markCached(authority: Authority, artifact: VerifiedNappletArtifact) {
    verifiedCacheReads.set(artifact, {user: authority.user, epoch: authority.epoch});
  }
  const held = new Map<string, {eventId: string; count: number; reference?: WeakRef<VerifiedNappletArtifact>}>();
  return {
    wasCached,
    hold(authority: Authority, artifact: VerifiedNappletArtifact) {
      const key = revisionKey(authority, artifact.manifest);
      const entry = held.get(key) ?? {eventId: artifact.manifest.eventId, count: 0};
      if (typeof WeakRef !== 'undefined') entry.reference = new WeakRef(artifact);
      entry.count++;
      held.set(key, entry);
      let released = false;
      return () => {
        if (released) return;
        released = true;
        if (--entry.count === 0) held.delete(key);
      };
    },
    protectedEvents: () => new Set([...held.values()].map(entry => entry.eventId)),
    async load(link: string, options: PublishedLoadOptions & {interactive?: boolean; waiting?: (value: boolean) => void}, authority: Authority, reviewedEventId?: string): Promise<VerifiedNappletArtifact> {
      const active = () => {
        if (options.signal.aborted) throw new PublishedLoadError();
        authority.assertActive();
        options.assertActive();
      };
      active();
      const read = options.interactive && reviewedEventId === undefined ? createInteractiveLookup(options.waiting) : resolvePublishedManifest;
      const manifest = await read(link, {...options, assertActive:active});
      active();
      // A changed target needs a new review before contacting any of its file servers.
      if (reviewedEventId !== undefined && manifest.id !== reviewedEventId) throw new ReviewedRevisionChanged();
      const key = revisionKey(authority, manifest);
      const live = held.get(key)?.reference?.deref();
      if (live && matches(live, manifest)) {
        try {
          const artifact = retainPublishedArtifact(live);
          if (wasCached(authority, live)) markCached(authority, artifact);
          return artifact;
        } catch { /* A mounted guest may already have released its file handle. */ }
      }
      let flight = flights.get(key);
      if (!flight) {
        const controller = new AbortController();
        const signal = controller.signal;
        const assertActive = () => { if (signal.aborted) throw new PublishedLoadError(); authority.assertActive(); };
        const read = async (): Promise<ReadResult> => {
          const stored = await readCache(authority, manifest.pubkey, verifiedPublicationIdentity(manifest).appId,
            manifest.eventId, signal, assertActive);
          if (stored) {
            try { assertActive(); if (matches(stored, manifest)) return {artifact: stored, fromCache: true}; }
            catch (error) { releasePublishedArtifact(stored); throw error; }
            releasePublishedArtifact(stored);
          }
          assertActive();
          const artifact = await downloadPublishedArtifact(manifest, {source: options.source, signal, assertActive});
          return {artifact, fromCache: false};
        };
        flight = {controller, consumers: 0, result: read()};
        flights.set(key, flight);
      }
      const shared = flight;
      const {artifact, fromCache} = await subscribe(shared, options.signal, () => {
        if (flights.get(key) === shared) flights.delete(key);
        shared.controller.abort();
        void shared.result.then(result => releasePublishedArtifact(result.artifact), () => {});
      });
      try {
        active();
        if (fromCache) markCached(authority, artifact);
        return artifact;
      }
      catch (error) { releasePublishedArtifact(artifact); throw error; }
    },
  };
}
