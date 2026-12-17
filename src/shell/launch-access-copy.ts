import {publishedAppLabel} from '../napplets/published-identity.ts';
import { MEDIA_ACCESS_DETAIL } from '../runtime/support-report.ts';

export const LEGACY_MANIFEST_NOTICE = 'This release uses an older publication format. Hypergolic verified its signature and checked its HTML against the hash in the signed file listing. Opening it uses legacy compatibility.';

const capabilityCopy = new Map<string, readonly [string, string]>([
  ['shell', ['Shell connection', 'Connect to Hypergolic and check which capabilities are available.']],
  ['lists', ['List changes', 'With Relay access, add or remove public app recommendations in batches. Public membership changes for mute lists, follow sets and starter packs require Identity access. Private event bookmarks also need Identity access. Both require a compatible signer. You review each change before publishing.']],
  ['identity', ['Identity data', 'Read your public account information. Some public lists, hard blocks and received zap receipts each need separate approval.']],
  ['neighbor', ['Nearby phones', 'Use the nearby channel shared with your paired phone. You review each outgoing event.']],
  ['catalog', ['Local app catalog', 'See verified named apps available on this device for your account, their supported actions, and your selected handlers.']],
  ['system', ['Runtime status', 'Read this napplet’s granted capabilities and limited service status. Separate approvals still apply to individual reads and publications.']],
  ['count', ['Event counts', 'Ask your first network relay how many public events match a filter.']],
  ['gamepad', ['Game controller', 'Read controller buttons and sticks while this napplet has focus.']],
  ['fs', ['Documents', 'Read, create and change files in this napplet’s Documents folder for your selected account.']],
  ['storage', ['App storage', 'Save data for this napplet under your selected identity.']],
  ['theme', ['Appearance', 'Follow Hypergolic’s light or dark theme.']],
  ['relay', ['Nostr relays', 'Read public events and ask to publish through your configured relays. Sending encrypted messages requires approval of the recipient and contents. Receiving decrypted messages requires separate approval and a compatible signer.']],
  ['resource', ['Resources', 'Download bounded resources through Hypergolic. Verified Hashtree files can be retrieved from your configured Blossom servers and decrypted on this device.']],
  ['upload', ['File uploads', 'Ask to upload files you choose to Blossom. Each upload needs your approval.']],
  ['link', ['Open links', 'Ask to open web pages or review a published napplet.']],
  ['intent', ['Actions in other napplets', 'Ask an installed napplet to perform an action. Each dispatch needs your approval.']],
  ['inc', ['Messages between napplets', 'Exchange messages with approved peers while Hypergolic is in the foreground.']],
  ['notify', ['Notifications', 'Show notifications inside Hypergolic.']],
  ['config', ['Settings', 'Use and request changes to this napplet’s settings in Hypergolic.']],
  ['outbox', ['Outbox routing', 'Read Nostr events or ask to publish using the relays associated with the accounts involved. When an approved public relay does not confirm delivery, Hypergolic can retry the same signed event at that destination while the app is open.']],
  ['keys', ['Keyboard shortcuts', 'Use hardware shortcuts while this napplet has focus.']],
  ['media', ['Media playback', MEDIA_ACCESS_DETAIL]],
  ['cvm', ['External tools', 'Find public providers and tools through your configured relays. Each encrypted request to free tools asks you to review the provider and what is sent.']],
  ['dm', ['Direct messages', 'Exchange private messages with other accounts.']],
  ['common', ['Nostr utilities', 'Use common Nostr tools. Profile lookup, public lists and social actions may need additional access.']],
]);


/** Details for compact access sheets that otherwise list only protocol domain names. */
export function reviewedAccessDetails(required: readonly string[], optional: readonly string[]) {
  const requested = new Set([...required, ...optional]);
  return ['identity', 'lists', 'outbox', 'relay', 'catalog', 'system', 'resource', 'media', 'cvm'].filter(domain => requested.has(domain))
    .map(domain => capabilityCopy.get(domain)![1]);
}

/** Publisher declarations are requests, never grants or proof of safety. */
export function launchAccessCopy(domain: string, unavailable: boolean) {
  const known = capabilityCopy.get(domain);
  return { name: known?.[0] ?? `Unrecognized capability · ${publishedAppLabel(domain)}`, description: unavailable
    ? 'Unavailable in Hypergolic. This access will not be granted; features that need it will not work.'
    : known?.[1] ?? 'Unrecognized capability declared by the publisher. Availability and behavior are not confirmed.' };
}
