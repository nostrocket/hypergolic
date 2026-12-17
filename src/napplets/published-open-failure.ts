import { PublishedLoadError } from './loader.ts';
import { PublishedTransferError } from './native-transfer.ts';
import { ReviewBusyError } from '../shell/review-slot.ts';

type PublishedOpenStage = 'review-cancelled' | 'unavailable' | 'capacity' | 'workspace' | 'startup' | 'restore';

export class PublishedOpenError extends Error {
  readonly stage: PublishedOpenStage;
  constructor(stage: PublishedOpenStage) {
    super('The published napplet could not be opened');
    this.name = 'PublishedOpenError';
    this.stage = stage;
  }
}

/** Only shell-authored text can enter the failure presentation. */
export function publishedOpenFailureText(error: unknown, surface: 'address' | 'saved-pin' = 'address'): string {
  try {
    if (error instanceof PublishedOpenError) {
      switch (error.stage) {
        case 'review-cancelled': return 'Opening cancelled. Open the napplet again when you’re ready to review its access.';
        case 'unavailable': return 'The workspace is unavailable. Return to Home, then try again.';
        case 'capacity': return 'The workspace is full. Close a card in All napplets, then try again.';
        case 'workspace': return 'The napplet could not be added to your workspace. Return to Home, then try again.';
        case 'startup': return 'The napplet did not finish starting. Try opening it again.';
        case 'restore': return 'The napplet could not restore its saved draft. Try opening it again.';
      }
    }
    if (error instanceof ReviewBusyError) return 'Another request is waiting for review. Finish it, then try opening this napplet again.';
    if (error instanceof PublishedTransferError) return 'Hypergolic verified the file but could not prepare it to run. Try opening it again.';
    if (error instanceof PublishedLoadError) {
      if (surface === 'saved-pin' && error.code === 'PUBLISHED_NOT_FOUND') {
        return 'The saved version was unavailable on your configured relays. Check your relay settings, then try again.';
      }
      switch (error.code) {
        case 'PUBLISHED_LOOKUP_UNAVAILABLE': return 'Hypergolic could not complete its relay lookup. Check your configured relays and connection, then try again.';
        case 'PUBLISHED_NOT_FOUND': return 'No matching signed publication was found on your configured relays. Check the address and try again.';
        case 'PUBLISHED_UNSUPPORTED_MANIFEST': return 'The signed napplet manifest uses an unsupported format. Check with the publisher for a compatible release.';
        case 'PUBLISHED_PIN_CONFLICT': return 'A different revision of this napplet is open or pinned. Open that card and check for an update.';
        case 'PUBLISHED_REVISION_CONFLICT': return 'Lookup returned conflicting signed revisions. Try again later.';
        case 'PUBLISHED_NO_DOWNLOAD_SERVER': return 'The signed publication lists no download server for its HTML file. Ask the publisher for a release with a download server.';
        case 'PUBLISHED_DOWNLOAD_UNAVAILABLE': return 'Hypergolic found the signed publication but could not download the napplet file. Try again.';
        case 'PUBLISHED_HASH_MISMATCH': return 'The downloaded file does not match the hash in the signed publication. Check with the publisher before opening this release.';
        case 'PUBLISHED_INVALID_HTML': return 'The downloaded file is not in a supported napplet HTML format. Check with the publisher for a compatible release.';
        case 'PUBLISHED_LOAD_FAILED': return 'Hypergolic could not verify the napplet. Check the address and try again.';
      }
    }
  } catch { /* Unknown errors must still use static fallback copy. */ }
  return surface === 'saved-pin' ? 'The saved napplet could not be opened. Try again.' : 'The napplet could not be opened. Try again.';
}
