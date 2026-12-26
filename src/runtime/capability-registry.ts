import type {CAPABILITY_DOMAINS} from './capability-definition.ts';
import {handleCatalog, handleCommon, handleCount, handleCvm, handleFiles, handleIdentity, handleLists, handleNeighbor, handleOutbox, handleRelay, handleResource, handleStorage, handleSystem,
  type CapabilityHandler} from './capability-handlers.ts';
import type {CapabilityLane} from './runtime-owner.ts';

interface CapabilityText {
  /** Short name on review screens. */
  readonly name: string;
  /** What the person allows, shown before they decide. */
  readonly access: string;
  /** What this version supports, shown in the support report. */
  readonly support?: string;
  /** Outline artwork in a 24 × 24 view box. */
  readonly icon: string;
}
/** A capability has a reply, a lane or both. `page` means the napplet page and native host handle it without the shell. */
type Handled = Readonly<{reply: CapabilityHandler; lanes?: readonly (CapabilityLane | 'page')[]}> |
  Readonly<{reply?: undefined; lanes: readonly [CapabilityLane | 'page', ...(CapabilityLane | 'page')[]]}>;
export type CapabilityEntry = Required<CapabilityText> & Handled;

/** Everything the shell holds about each capability. A new name in config/capabilities.json does not compile without an entry. */
const capabilities: Readonly<Record<typeof CAPABILITY_DOMAINS[number], CapabilityEntry>> = {
  identity: {
    name: 'Identity data',
    access: 'Read your public account information. Some public lists, hard blocks and received zap receipts each need separate approval.',
    support: 'Read public profile information and requested lists. Public list data, hard blocks and received zap receipts need separate approval.',
    icon: 'M16 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0z M3 21v-1c0-4 4-6 9-6s9 2 9 6v1',
    reply: handleIdentity,
  },
  storage: {
    name: 'App storage',
    access: 'Save data for this napplet under your selected identity.',
    support: 'Each account and napplet gets isolated storage by version and scope. Each namespace holds up to 1 MiB, with at most 512 KiB per value.',
    icon: 'M20 5.5c0 2-3.6 3.5-8 3.5s-8-1.5-8-3.5S7.6 2 12 2s8 1.5 8 3.5z M4 5.5v13c0 2 3.6 3.5 8 3.5s8-1.5 8-3.5v-13 M4 12c0 2 3.6 3.5 8 3.5s8-1.5 8-3.5',
    reply: handleStorage,
  },
  theme: {
    name: 'Appearance',
    access: 'Follow Hypergolic’s light or dark theme.',
    support: 'Shell colours are delivered; the selected theme profile is bounded.',
    icon: 'M20.5 14.3A9 9 0 0 1 9.7 3.5a9 9 0 1 0 10.8 10.8z',
    lanes: ['page'],
  },
  relay: {
    name: 'Nostr relays',
    access: 'Read public events and ask to publish through your configured relays. Sending encrypted messages requires approval of the recipient and contents. Receiving decrypted messages requires separate approval and a compatible signer.',
    support: 'Query and subscribe to public events. Each publication needs approval. A compatible signer can encrypt NIP-04 and NIP-44 kind 4 messages for a selected recipient. Reading decrypted messages through a query or subscription requires separate approval and a verified private guest channel.',
    icon: 'M4.6 15.5a9 9 0 1 1 14.8 0 M7.8 13a5 5 0 1 1 8.4 0 M13.5 10a1.5 1.5 0 1 1-3 0 1.5 1.5 0 0 1 3 0z M7.5 22 12 12l4.5 10 M9 19h6',
    reply: handleRelay,
    lanes: ['approval', 'subscription'],
  },
  resource: {
    name: 'Resources',
    access: 'Download bounded resources through Hypergolic. Verified Hashtree files can be retrieved from your configured Blossom servers and decrypted on this device.',
    support: 'Bounded HTTPS, Blossom, verified Hashtree file reads, one-hop Nostr and data bytes. Selected SVGs render as PNG. Audio and video support depends on format.',
    icon: 'M12 3v12m-5-5 5 5 5-5 M4 15v5h16v-5',
    reply: handleResource,
  },
  upload: {
    name: 'File uploads',
    access: 'Ask to upload files you choose to Blossom. Each upload needs your approval.',
    support: 'Blossom only; selected files, metadata sanitation and approval for every upload.',
    icon: 'M5 2.5h9l5 5V21H5z M14 3v5h5 M12 18v-7m-3 3 3-3 3 3',
    lanes: ['upload'],
  },
  link: {
    name: 'Open links',
    access: 'Ask to open web pages or review a published napplet.',
    support: 'HTTPS uses the device handler after review. Named napplet links open through verified shell review. Other references are unavailable.',
    icon: 'M10 14l4-4 M8 15l-1 1a3 3 0 0 1-4-4l4-4a4 4 0 0 1 5.5 0 M16 9l1-1a3 3 0 0 1 4 4l-4 4a4 4 0 0 1-5.5 0',
    lanes: ['napplet-link'],
  },
  intent: {
    name: 'Actions in other napplets',
    access: 'Ask an installed napplet to perform an action. Each dispatch needs your approval.',
    support: 'Reviewed dispatch to installed napplets, including NIP-5D intent delivery. Uninstalled handler discovery is unavailable.',
    icon: 'M3 5h7v7H3z M14 14h7v7h-7z M14 6h3a2 2 0 0 1 2 2v3m-3-3 3 3 3-3',
    lanes: ['routing'],
  },
  inc: {
    name: 'Messages between napplets',
    access: 'Exchange messages with approved peers while Hypergolic is in the foreground.',
    support: 'Selected session-bound messages and channels; no background delivery.',
    icon: 'M2.5 3.5h14v10H8L4 17v-3.5H2.5z M10 17v1.5h6l4 3v-3h1.5V9H20',
    lanes: ['routing'],
  },
  notify: {
    name: 'Notifications',
    access: 'Show notifications inside Hypergolic.',
    support: 'Foreground shell notifications. OS push is unavailable.',
    icon: 'M4 17c2-2 2.5-4 2.5-7a5.5 5.5 0 0 1 11 0c0 3 .5 5 2.5 7z M10 20a2.2 2.2 0 0 0 4 0 M12 2v2',
    lanes: ['presentation'],
  },
  config: {
    name: 'Settings',
    access: 'Use and request changes to this napplet’s settings in Hypergolic.',
    support: 'Register a configuration schema and edit retained settings in the shell. Schemas support four object levels within a 32 KiB JSON envelope.',
    icon: 'M3 6h4m4 0h10 M3 12h12m4 0h2 M3 18h2m4 0h12 M7 4v4h4V4z M15 10v4h4v-4z M5 16v4h4v-4z',
    lanes: ['configuration'],
  },
  outbox: {
    name: 'Outbox routing',
    access: 'Read Nostr events or ask to publish using the relays associated with the accounts involved. When an approved public relay does not confirm delivery, Hypergolic can retry the same signed event at that destination while the app is open.',
    support: 'Query up to 200 public events, subscribe and review individual publications. For an eligible public delivery, Hypergolic can retry the same signed event at the approved destinations while open. Raw Relay operations require a separate grant.',
    icon: 'M3 13l2-4h3 M16 9h3l2 4v7H3v-7h5l1.5 3h5l1.5-3h5 M12 12V2m-4 4 4-4 4 4',
    reply: handleOutbox,
    lanes: ['approval', 'outbox-subscription'],
  },
  keys: {
    name: 'Keyboard shortcuts',
    access: 'Use hardware shortcuts while this napplet has focus.',
    support: 'Hardware keyboard actions for the focused napplet. Ordinary suggested shortcuts can work outside text entry.',
    icon: 'M2 5h20v14H2z M6 9h1m3 0h1m3 0h1m3 0h.2 M6 12h1m3 0h1m3 0h1m3 0h.2 M8 15h8',
    lanes: ['page'],
  },
  media: {
    name: 'Media playback',
    access: 'Media access lets this napplet register its own foreground player or offer public HTTPS videos, finite MP3 and AAC audio, and MP3 radio for playback in the shell. Play in the shell authorizes a video download up to 256 MiB, finite audio up to 256 MiB, or foreground radio up to 15 minutes and 32 MiB. Finite audio can keep playing when the screen locks. Stop it in the system media controls or close the card. Sources may redirect to other public HTTPS sites.',
    support: 'Foreground napplet-owned playback and shell-owned HTTPS MP4, progressive MP3 and AAC, and bounded MP3 radio. Shell-owned sources require native Play for their first fetch. Finite audio supports system media controls and playback while locked. Radio is limited to 15 minutes and 32 MiB.',
    icon: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0z M10 8l6 4-6 4z',
    lanes: ['page'],
  },
  common: {
    name: 'Nostr utilities',
    access: 'Use common Nostr tools. Profile lookup, public lists and social actions may need additional access.',
    support: 'Public NIP-19 helpers. Profile lookup needs a Relay or Outbox grant; follows needs Identity. Social writes need renewed Common access, Identity and Relay or Outbox, a selected signing method and exact event approval. A reviewed follow replacement can use a 960 KiB publication frame. Other publications keep their own limits.',
    icon: 'M3 8h18v12H3z M8 8V5a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v3 M3 12l9 2 9-2 M12 12v3',
    reply: handleCommon,
  },
  cvm: {
    name: 'External tools',
    access: 'Find public providers and tools through your configured relays. Each encrypted request to free tools asks you to review the provider and what is sent.',
    support: 'Discover public providers and tool schemas through your configured relays. Each encrypted request to a free tool needs foreground review of the provider and arguments. Requests can run for up to 2 minutes.',
    icon: 'M12 2.5 21 7.5v9L12 22l-9-5.5v-9z M3 7.5l9 5 9-5 M12 12.5V22',
    reply: handleCvm,
    lanes: ['cvm'],
  },
  lists: {
    name: 'List changes',
    access: 'With Relay access, add or remove public app recommendations in batches. Public membership changes for mute lists, follow sets and starter packs require Identity access. Private event bookmarks also need Identity access. Both require a compatible signer. You review each change before publishing.',
    support: 'With Relay access, add or remove batches of public napplet recommendations after review. Public membership changes for mute lists, follow sets and starter packs require Identity access. Private event bookmarks also need Identity access. Both require a compatible signer and approval for each change.',
    icon: 'M8 6h13 M8 12h13 M8 18h13 M3 6h.1 M3 12h.1 M3 18h.1',
    reply: handleLists,
  },
  fs: {
    name: 'Documents',
    access: 'Read, create and change files in this napplet’s Documents folder for your selected account.',
    support: 'Read, create, move, delete and watch files and folders private to this napplet and account. Browse device files imports a copy of one file you select.',
    icon: 'M3 6h7l2 3h9v11H3z M3 6V4h7l2 2h7v3',
    reply: handleFiles,
  },
  gamepad: {
    name: 'Game controller',
    access: 'Read controller buttons and sticks while this napplet has focus.',
    support: 'Read connected controllers. Only the focused napplet receives live button and stick values.',
    icon: 'M7 6h10c2 0 3 2 3.5 4l1 5c.6 3-1.6 4.8-3.7 2.6L15.2 15H8.8l-2.6 2.6C4.1 19.8 1.9 18 2.5 15l1-5C4 8 5 6 7 6z M6 10.5h4m-2-2v4 M15.7 10.8h.1m2-1.8h.1',
    lanes: ['page'],
  },
  neighbor: {
    name: 'Nearby phones',
    access: 'Use the nearby channel shared with your paired phone. You can approve a message once or allow matching messages for this connection.',
    support: 'See all neighborhoods you carry, the peers you share them with, and which peers are reachable. Sharing a neighborhood requires your approval.',
    icon: 'M2 6h7v13H2z M15 5h7v13h-7z M5 16h1m12-1h1 M10 9h3l-1.5-1.5 M14 14h-3l1.5 1.5',
    reply: handleNeighbor,
  },
  count: {
    name: 'Event counts',
    access: 'Ask your first network relay how many public events match a filter.',
    support: 'Count matching public events on your first network relay. Some relays cannot report an exact count.',
    icon: 'M5 5v14 M9 5v14 M13 5v14 M17 5v14 M3 16l17-9',
    reply: handleCount,
  },
  catalog: {
    name: 'Local app catalog',
    access: 'See verified named apps available on this device for your account, their supported actions, and your selected handlers.',
    support: 'Read verified named napplets available locally for this account, including their roles and current handlers.',
    icon: 'M3 4h7v7H3z M14 4h7v7h-7z M3 15h7v6H3z M14 15h7v6h-7z',
    reply: handleCatalog,
  },
  system: {
    name: 'Runtime status',
    access: 'Read this napplet’s granted capabilities and limited service status. Separate approvals still apply to individual reads and publications.',
    support: 'Read the napplet’s scoped grant, service status and resource use. The presence of a capability does not grant separately reviewed operations.',
    icon: 'M3 4h18v13H3z M7 11h2l2-4 2 7 2-3h2 M12 17v4 M8 21h8',
    reply: handleSystem,
  },
};

/** Names a publisher may declare that are never granted. */
const declaredOnly: Readonly<Record<'shell' | 'dm', CapabilityText>> = {
  shell: {
    name: 'Shell connection',
    access: 'Connect to Hypergolic and check which capabilities are available.',
    support: 'Handshake and scoped discovery are implemented. Availability is not a full conformance assessment.',
    icon: 'M3 4h18v16H3z M3 8h18 M7 12l2 2-2 2 M12 16h4',
  },
  dm: {
    name: 'Direct messages',
    access: 'Exchange private messages with other accounts.',
    icon: 'M3 5h18v14H3z M3 6l9 7 9-7',
  },
};

const entries: ReadonlyMap<string, CapabilityEntry> = new Map(Object.entries(capabilities));
const texts: ReadonlyMap<string, CapabilityText> = new Map([...entries, ...Object.entries(declaredOnly)]);
/** Names come from napplets, so an unknown one finds nothing. */
export function capabilityEntry(domain: string): CapabilityEntry | undefined { return entries.get(domain); }
export function capabilityText(domain: string): CapabilityText | undefined { return texts.get(domain); }
