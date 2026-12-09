import { PublishedLoadError } from './loader.ts';

/** Only shell-authored text can enter the failure presentation. */
export function publishedOpenFailureText(error: unknown): string {
  try {
    if (error instanceof PublishedLoadError) {
      switch (error.code) {
        case 'PUBLISHED_LOOKUP_UNAVAILABLE': return 'Hypergolic could not complete its relay lookup. Check your configured relays and connection, then try again.';
        case 'PUBLISHED_NOT_FOUND': return 'No matching signed publication was found on your configured relays. Check the address and try again.';
        case 'PUBLISHED_UNSUPPORTED_MANIFEST': return 'The signed napplet manifest uses an unsupported format.';
        case 'PUBLISHED_PIN_CONFLICT': return 'A different revision of this napplet is open or pinned. Open that card and check for an update.';
        case 'PUBLISHED_REVISION_CONFLICT': return 'Lookup returned conflicting signed revisions. Try again later.';
        case 'PUBLISHED_NO_DOWNLOAD_SERVER': return 'The signed publication lists no download server for its HTML file.';
        case 'PUBLISHED_DOWNLOAD_UNAVAILABLE': return 'Hypergolic found the signed publication but could not download the napplet file. Try again.';
        case 'PUBLISHED_HASH_MISMATCH': return 'The downloaded file does not match the hash in the signed publication.';
        case 'PUBLISHED_INVALID_HTML': return 'The downloaded file is not in a supported napplet HTML format.';
        case 'PUBLISHED_LOAD_FAILED': return 'Hypergolic could not verify the napplet. Check the address and try again.';
      }
    }
  } catch { /* Unknown errors must still use static fallback copy. */ }
  return 'The napplet could not be opened. Try again.';
}
