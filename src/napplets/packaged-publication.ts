import { PublishedLoadError } from './loader.ts';
import { resolvePublishedReference } from './resolve-link.ts';
import { verifyArtifact, verifyManifest } from './verified-artifact.ts';

/** Supplied by the shell build. Neither a guest nor a relay can add an entry. */
export type PackagedPublication = Readonly<{
  eventId: string;
  signedEvent: unknown;
  readHtml: () => Uint8Array;
}>;

/** Resolve only an explicit, immutable release. Never shadow a latest-version lookup. */
export async function readPackagedPublication(entries: readonly PackagedPublication[], link: string,
  eventId: string, active: () => void) {
  active();
  const matches = entries.filter(entry => entry.eventId === eventId);
  if (matches.length === 0) return null;
  const entry = matches[0]!;
  const coordinate = resolvePublishedReference(link);
  if (matches.length !== 1 || coordinate.kind !== 35129) throw new PublishedLoadError();
  const manifest = await verifyManifest(coordinate, entry.signedEvent);
  active();
  if (manifest.format !== 'nip-5d' || manifest.eventId !== eventId) throw new PublishedLoadError();
  const artifact = await verifyArtifact(manifest, entry.readHtml());
  active();
  return artifact;
}
