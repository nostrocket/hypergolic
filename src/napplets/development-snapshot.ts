import {PublishedLoadError, type PublishedArtifactSource, type DevelopmentSnapshotReader} from './loader.ts';
import {resolvePublishedReference} from './resolve-link.ts';

/** A single development fixture supplies the relay and blob responses for this open only.
 * The ordinary loader authenticates the exact event and checks the HTML before review. */
export async function developmentSnapshotSource(link: string, read: DevelopmentSnapshotReader,
  active: () => void): Promise<PublishedArtifactSource | null> {
  const requested = resolvePublishedReference(link);
  if (requested.kind !== 5129) return null;
  active();
  try {
    const raw = await read(requested.eventId);
    active();
    if (raw === null) return null;
    if (typeof raw !== 'string' || new TextEncoder().encode(raw).length > 1024 * 1024) throw new PublishedLoadError();
    const envelope = JSON.parse(raw);
    if (!envelope || Object.keys(envelope).length !== 2 || !Object.hasOwn(envelope, 'event') ||
        !Object.hasOwn(envelope, 'html') || typeof envelope.html !== 'string') throw new PublishedLoadError();
    const {event, html} = envelope;
    if (JSON.stringify({event, html}) !== raw) throw new PublishedLoadError();
    return {
      async query(coordinate, _relays, pin, signal, discovery) {
        if (signal.aborted || discovery || pin !== null || coordinate.kind !== 5129 ||
            coordinate.eventId !== requested.eventId) throw new PublishedLoadError();
        return [event];
      },
      async readHtml(hash, _servers, limit, signal) {
        if (signal.aborted || !event.tags.some((tag: string[]) => tag[0] === 'x' && tag[1] === hash)) {
          throw new PublishedLoadError();
        }
        const bytes = new TextEncoder().encode(html);
        if (bytes.length > limit) throw new PublishedLoadError();
        return bytes;
      },
    };
  } catch {
    // Never turn an invalid private fixture into a public lookup.
    throw new PublishedLoadError();
  }
}
