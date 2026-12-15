import {confirmedExit, type HostFailure} from '../runtime/renderer-recovery.ts';

/** Turn native host state into a short status suitable for the visible shell. */
export function runtimeStatus(event: { type: 'ready' } | Omit<HostFailure, 'sessionId'>): string {
  if (event.type === 'ready') return 'Runtime connected';
  // The recovery view owns both the progress and manual fallback messages.
  if (confirmedExit(event)) return '';
  if (event.code === 'webview-update-required') {
    return 'Android System WebView needs an update before napplets can open.';
  }
  if (event.code === 'gamepad-isolation') {
    return 'Controller input could not be isolated. Update Android System WebView or iOS, then reopen this napplet.';
  }
  return `Runtime unavailable: ${event.code}`;
}
