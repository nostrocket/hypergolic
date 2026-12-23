import { REQUIRED_DOMAINS } from './capability-definition.ts';
import { SUPPORTED_CAPABILITY_DOMAINS } from './capability-protocol.ts';
import { REVIEWED_DATA_DOMAINS, REVIEWED_DATA_FINGERPRINTS } from './reviewed-data-access.ts';

export type SupportAvailability = 'available' | 'unavailable' | 'unknown';
// Bump when public availability, operations or limits change: this identifies reviewed support.
const PROFILE_PREFIX = 'hypergolic-native-2026-11-06';
const BASE_SUPPORT_PROFILE = `${PROFILE_PREFIX}-v1`;
const INTENT_SUPPORT_PROFILE = 'hypergolic-native-2026-11-06-intent-v1';
export const MEDIA_ACCESS_DETAIL = 'Media access lets this napplet register its own foreground player or offer public HTTPS videos, finite MP3 and AAC audio, and MP3 radio for playback in the shell. Play in the shell authorizes a video download up to 256 MiB, finite audio up to 256 MiB, or foreground radio up to 15 minutes and 32 MiB. Finite audio can keep playing when the screen locks. Stop it in the system media controls or close the card. Sources may redirect to other public HTTPS sites.';
const MEDIA_SUPPORT_PROFILE = `${PROFILE_PREFIX}-media-file-v1`;
const LIVE_MEDIA_SUPPORT_PROFILE = `${PROFILE_PREFIX}-media-live-mp3-v1`;
const BACKGROUND_MEDIA_SUPPORT_PROFILE = 'background-audio-v1';
const PROGRESSIVE_MEDIA_SUPPORT_PROFILE = 'progressive-audio-v1';
const GUEST_MEDIA_SUPPORT_PROFILE = 'napplet-owned-media-v1';
const COMMON_SOCIAL_SUPPORT_PROFILE=`${PROFILE_PREFIX}-common-social-v1`;
const CVM_SUPPORT_PROFILE=`${PROFILE_PREFIX}-cvm-free-foreground-v1`;
const CVM_DIRECTORY_SUPPORT_PROFILE = `${PROFILE_PREFIX}-cvm-directory-free-v2`;
const LISTS_SUPPORT_PROFILE = 'public-napplet-recommendations-v1';
export const REPORTED_SUPPORT_PROFILE = `${PROFILE_PREFIX}-outbox-keys-v1/${MEDIA_SUPPORT_PROFILE}/${LIVE_MEDIA_SUPPORT_PROFILE}/${GUEST_MEDIA_SUPPORT_PROFILE}/${PROGRESSIVE_MEDIA_SUPPORT_PROFILE}/${BACKGROUND_MEDIA_SUPPORT_PROFILE}/${PROFILE_PREFIX}-common-read-v1/${COMMON_SOCIAL_SUPPORT_PROFILE}/${CVM_DIRECTORY_SUPPORT_PROFILE}/${LISTS_SUPPORT_PROFILE}/private-documents-v1/focus-gamepad-v1/neighborhoods-v1/relay-count-v1/verified-catalog-v1/scoped-system-v1/resource-hashtree-read-v1/config-bounded-schema-v2/documents-tree-v1/hashtree-mutable-v2/${Object.values(REVIEWED_DATA_FINGERPRINTS).join('/')}`;
const beforeCatalogDomains = Object.freeze(SUPPORTED_CAPABILITY_DOMAINS.filter(domain => domain !== 'catalog' && domain !== 'system'));
const beforeCountDomains = Object.freeze(beforeCatalogDomains.filter(domain => domain !== 'count'));
const beforeNeighborDomains = Object.freeze(beforeCountDomains.filter(domain => domain !== 'neighbor'));
export type ReviewedSupportProfile = 'current' | 'before-reviewed-data' | 'before-cvm-directory' | 'before-background' | 'before-progressive' | 'before-v060' | 'before-catalog' | 'before-count' | 'before-neighbor' | 'before-gamepad' | 'before-fs' | 'before-lists' | 'before-live' | 'before-cvm' | 'before-social' | 'before-common' | 'legacy';
const beforeGamepadDomains = Object.freeze(beforeNeighborDomains.filter(domain => domain !== 'gamepad'));
const beforeFsDomains = Object.freeze(beforeGamepadDomains.filter(domain => domain !== 'fs'));
const beforeListsDomains = Object.freeze(beforeFsDomains.filter(domain => domain !== 'lists'));
const beforeCommonDomains = Object.freeze(beforeListsDomains.filter(domain => domain !== 'common' && domain !== 'cvm'));
const legacyDomains = Object.freeze(['identity', 'storage', 'theme', 'relay', 'resource', 'upload',
  'link', 'intent', 'inc', 'notify', 'config', 'outbox']);

const notes: Readonly<Record<string, string>> = Object.freeze({
  shell: 'Handshake and scoped discovery are implemented. Availability is not a full conformance assessment.',
  theme: 'Shell colours are delivered; the selected theme profile is bounded.',
  identity: 'Read public profile information and requested lists. Public list data, hard blocks and received zap receipts need separate approval.',
  neighbor: 'See all neighborhoods you carry, the peers you share them with, and which peers are reachable. Sharing a neighborhood requires your approval.',
  system: 'Read the napplet’s scoped grant, service status and resource use. The presence of a capability does not grant separately reviewed operations.',
  catalog: 'Read verified named napplets available locally for this account, including their roles and current handlers.',
  count: 'Count matching public events on your first network relay. Some relays cannot report an exact count.',
  gamepad: 'Read connected controllers. Only the focused napplet receives live button and stick values.',
  fs: 'Read, create, move, delete and watch files and folders private to this napplet and account. Browse device files imports a copy of one file you select.',
  storage: 'Each account and napplet gets isolated storage by version and scope. Each namespace holds up to 1 MiB, with at most 512 KiB per value.',
  relay: 'Query and subscribe to public events. Each publication needs approval. A compatible signer can encrypt NIP-04 and NIP-44 kind 4 messages for a selected recipient. Reading decrypted messages through a query or subscription requires separate approval and a verified private guest channel.',
  resource: 'Bounded HTTPS, Blossom, verified Hashtree file reads, one-hop Nostr and data bytes. Selected SVGs render as PNG. Audio and video support depends on format.',
  upload: 'Blossom only; selected files, metadata sanitation and approval for every upload.',
  lists: 'With Relay access, add or remove batches of public napplet recommendations after review. Public membership changes for mute lists, follow sets and starter packs require Identity access. Private event bookmarks also need Identity access. Both require a compatible signer and approval for each change.',
  link: 'HTTPS uses the device handler after review. Named napplet links open through verified shell review. Other references are unavailable.',
  intent: 'Reviewed dispatch to installed napplets, including NIP-5D intent delivery. Uninstalled handler discovery is unavailable.',
  inc: 'Selected session-bound messages and channels; no background delivery.',
  notify: 'Foreground shell notifications. OS push is unavailable.',
  config: 'Register a configuration schema and edit retained settings in the shell. Schemas support four object levels within a 32 KiB JSON envelope.',
  outbox: 'Query up to 200 public events, subscribe and review individual publications. For an eligible public delivery, Hypergolic can retry the same signed event at the approved destinations while open. Raw Relay operations require a separate grant.',
  keys: 'Hardware keyboard actions for the focused napplet. Ordinary suggested shortcuts can work outside text entry.',
  media: 'Foreground napplet-owned playback and shell-owned HTTPS MP4, progressive MP3 and AAC, and bounded MP3 radio. Shell-owned sources require native Play for their first fetch. Finite audio supports system media controls and playback while locked. Radio is limited to 15 minutes and 32 MiB.',
  cvm: 'Discover public providers and tool schemas through your configured relays. Each encrypted request to a free tool needs foreground review of the provider and arguments. Requests can run for up to 2 minutes.',
  common: 'Public NIP-19 helpers. Profile lookup needs a Relay or Outbox grant; follows needs Identity. Social writes need renewed Common access, Identity and Relay or Outbox, a selected signing method and exact event approval. A reviewed follow replacement can use a 960 KiB publication frame. Other publications keep their own limits.',
});

export function supportForDomain(domain: string): Readonly<{status: SupportAvailability; detail: string}> {
  const available = domain === 'shell' || SUPPORTED_CAPABILITY_DOMAINS.includes(domain);
  return Object.freeze({status: available ? 'available' : 'unavailable',
    detail: notes[domain] ?? 'This shell does not provide this NAP. No permission can enable it.'});
}

function supportProfile(requested: readonly string[], policy: ReviewedSupportProfile,granted:readonly string[]): string {
  const directory = policy === 'current' || policy === 'before-reviewed-data';
  if (policy === 'before-reviewed-data') policy = 'current';
  if (policy === 'before-cvm-directory') policy = 'current';
  const tree = ['current','before-background','before-progressive'].includes(policy) && requested.includes('fs') && granted.includes('fs');
  const backgroundMedia = policy === 'current' && requested.includes('media');
  const progressiveMedia = ['current', 'before-background'].includes(policy) && requested.includes('media');
  const guestMedia = ['current', 'before-background', 'before-progressive'].includes(policy) && requested.includes('media');
  if (['before-v060', 'before-progressive', 'before-background'].includes(policy)) policy = 'current';
  const hashtree = policy === 'current' && granted.includes('resource') && requested.includes('resource');
  const system = policy === 'current' && granted.includes('system') && requested.includes('system');
  const catalog = policy === 'current' && granted.includes('catalog') && requested.includes('catalog');
  if (policy === 'before-catalog') policy = 'current';
  const count = policy === 'current' && granted.includes('count') && requested.includes('count');
  if (policy === 'before-count') policy = 'current';
  if (policy === 'before-neighbor') policy = 'current';
  const gamepad = policy === 'current' && granted.includes('gamepad') && requested.includes('gamepad');
  if (policy === 'before-gamepad') policy = 'current';
  const intent = requested.includes('intent');
  const previous = intent ? INTENT_SUPPORT_PROFILE : BASE_SUPPORT_PROFILE;
  if (policy === 'legacy') return previous;
  const added = ['outbox', 'keys'].filter(domain => requested.includes(domain));
  if (intent && added.length) added.push('intent');
  const profile = added.length ? `${PROFILE_PREFIX}-${added.join('-')}-v1` : previous;
  const finite = requested.includes('media') ? `${profile}/${MEDIA_SUPPORT_PROFILE}` : profile;
  const media = (policy==='current'||policy==='before-fs'||policy==='before-lists')&&requested.includes('media')?`${finite}/${LIVE_MEDIA_SUPPORT_PROFILE}`:finite;
  const foreground = guestMedia ? `${media}/${GUEST_MEDIA_SUPPORT_PROFILE}` : media;
  const progressive = progressiveMedia ? `${foreground}/${PROGRESSIVE_MEDIA_SUPPORT_PROFILE}` : foreground;
  const playback = backgroundMedia ? `${progressive}/${BACKGROUND_MEDIA_SUPPORT_PROFILE}` : progressive;
  const read=policy!=='before-common'&&requested.includes('common')?`${playback}/${PROFILE_PREFIX}-common-read-v1`:playback;
  const social=granted.includes('common')&&granted.includes('identity')&&(granted.includes('relay')||granted.includes('outbox'));
  const selected=(['current','before-fs','before-lists','before-live','before-cvm'].includes(policy))&&social&&requested.includes('common')?`${read}/${COMMON_SOCIAL_SUPPORT_PROFILE}`:read;
  const cvm = (policy==='current'||policy==='before-fs'||policy==='before-lists'||policy==='before-live')&&requested.includes('cvm')&&granted.includes('cvm')?`${selected}/${directory ? CVM_DIRECTORY_SUPPORT_PROFILE : CVM_SUPPORT_PROFILE}`:selected;
  const lists = (policy === 'current' || policy === 'before-fs') && granted.includes('lists') && requested.includes('lists') ? `${cvm}/${LISTS_SUPPORT_PROFILE}` : cvm;
  const documents = policy === 'current' && granted.includes('fs') && requested.includes('fs') ? lists + '/private-documents-v1' : lists;
  const controllers = gamepad ? documents + '/focus-gamepad-v1' : documents;
  const nearby = granted.includes('neighbor') && requested.includes('neighbor') ? controllers + '/neighborhoods-v1' : controllers;
  const counted = count ? nearby + '/relay-count-v1' : nearby;
  const cataloged = catalog ? counted + '/verified-catalog-v1' : counted;
  const scoped = system ? cataloged + '/scoped-system-v1' : cataloged;
  const resources = hashtree ? scoped + '/resource-hashtree-read-v1' : scoped;
  return tree ? resources + '/documents-tree-v1' : resources;
}

export function capabilityCompatibility(requested: readonly string[], available: readonly string[] = SUPPORTED_CAPABILITY_DOMAINS,
  policy: ReviewedSupportProfile = 'current',combinedRequested:readonly string[]=requested) {
  const offered = new Set(available);
  const wanted = new Set(combinedRequested);
  for (const [domain, required] of Object.entries(REQUIRED_DOMAINS)) {
    if (!required.every(other => wanted.has(other))) offered.delete(domain);
  }
  const domains = Object.freeze([...requested].filter(domain => offered.has(domain)).sort());
  const unsupportedDomains = Object.freeze([...requested].filter(domain => domain !== 'shell' && !offered.has(domain)).sort());
  const granted = combinedRequested.filter(domain => offered.has(domain));
  const base = supportProfile(requested, policy, granted);
  const data = policy === 'current' ? REVIEWED_DATA_DOMAINS.filter(domain => domains.includes(domain)) : [];
  const profile = [base, ...data.map(domain => REVIEWED_DATA_FINGERPRINTS[domain])].join('/');
  return Object.freeze({domains, unsupportedDomains,
    review: JSON.stringify({profile, requested: [...requested].sort(), domains})});
}

export function reviewedCapabilityCompatibility(requested: readonly string[], policy: ReviewedSupportProfile,combinedRequested:readonly string[]=requested) {
  const available = policy === 'legacy' ? legacyDomains : policy === 'before-common' ? beforeCommonDomains : (policy==='current'||policy==='before-reviewed-data'||policy==='before-cvm-directory'||policy==='before-v060'||policy==='before-progressive'||policy==='before-background') ? SUPPORTED_CAPABILITY_DOMAINS : policy === 'before-catalog' ? beforeCatalogDomains : policy === 'before-count' ? beforeCountDomains : policy === 'before-neighbor' ? beforeNeighborDomains : policy==='before-gamepad'?beforeGamepadDomains:policy==='before-fs'?beforeFsDomains:policy==='before-lists'||policy==='before-live'?beforeListsDomains:beforeListsDomains.filter(domain=>domain!=='cvm');
  return capabilityCompatibility(requested, available, policy,combinedRequested);
}
