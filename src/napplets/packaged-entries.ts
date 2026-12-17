import profile from '../../assets/napplets/profile.mjs';
import type {PackagedPublication} from './packaged-publication.ts';

/** Only reviewed, signed publications distributed with this shell. */
export const packagedEntries: readonly PackagedPublication[] = Object.freeze([
  {eventId: profile.event.id, signedEvent: profile.event, readHtml: () => new TextEncoder().encode(profile.html)},
]);
