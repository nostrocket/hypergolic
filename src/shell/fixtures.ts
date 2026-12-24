import { emptyWorkspace, focusNapplet, openNapplet, type NappletDescriptor, type Workspace } from './workspace.ts';
import { ARCHIVED_FIXTURES, BUNDLED_FIXTURES, type BundledFixture } from '../runtime/bundled-catalog.ts';
import { rootPublisher, snapshotEventId } from '../napplets/published-identity.ts';

export type BundledVariant = Exclude<BundledFixture, (typeof ARCHIVED_FIXTURES)[number]> | 'state-lab-other-publisher';
const variants: readonly BundledVariant[] = ['napplet-discovery', 'keyboard-lab', 'catalog-lab', 'system-lab', 'close-lab', 'nap-support', 'routing-lab-peer', 'routing-lab', 'upload-lab', 'state-lab-other-publisher', 'resource-lab', 'feed-lab', 'approval-lab', 'state-lab-peer', 'state-lab', 'ux-lab'];
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
// Retained bundled descriptors may load only the explicitly reviewed packaged replacement.
const previousSupportVersions = [
  '4287dd0cd25f4e6bfcf5ccb042e2dbd3694cf6cc52fe22bcd33016879f6fc246',
  'c3a7144af9459c516f07ef1732913d7edc3d059fc6a2e489f3e3bb33c2350337',
  'cca70f94ddf8229db82ea57947fcd7ccef8941f0134ccaed61dabc19c34c0b01',
  'b2e82836a27baa8c5556408a1d4e0c23b8d0d14e748e1f0113ce0a5959fe0e5e',
  '397397607b5ee29b59a024b9c223095720a62857f162f9c883b28cec0f6ea47b',
  '2d98a33d2de274693e69191347614149f768844281a2bd0c184ba506e03cf341',
  'a03b45352c3123bca712ecdd4f4ee659694b9299a10aa7d1478e0f14dcd8e66c',
  'd580bdedb19857d66a4b5f2928016c3f756960f42e56f7d98f8fb98df90f1653',
];
const previousDiscoveryVersions = [
  '10acb5192d626ca5b73a48a4067c62964ffc8fed69a6b40216fb1b0f178fb743',
  '27b942464ddf6fbb2479922acc06e33bc0926edfff36dd8f2d55336380836fda',
  'd090578d980c6b5eae07bc6ff1d17484eafdf478266caeddbd24c3958d163e2b',
  '013ae4e8a8ca58bf29f684f3acdde671cb95985cc28f8122c5f8bb776dcae5e8',
  '1b9f4d2e499b93fd40ee93e726514461913ba1f7518e06d19b5b6dba2a7f3ff7',
  '1ce8c075ced201b946663d4dff552c279ad220f713ee31c6978071ed127c1178',
  '3f4fa666ad26dcdcc749dfd8d49d112317c21f16df1044beea9ee5993031c8c2',
  '62da6d87e3ffce98eeacb43c113f4896ed4b8d544790da21e8852e7545f6a098',
  '2b78ae100e81888b746058917fee9bf14d9f3c843441eae419240077a79c5703',
  '141fc8164afafc4dbee6f781fa8316c4dcdc4de46485eec81ef095bbe448ce82',
  'beedd15987c54107612ed736a1118097c20838fb46dd45381c745b1e79f09f8e',
  'c19ed96d4b7e1ea3cd6ac57b447fff9521bceaa2723e7e8d7dc4c2dd58049a13',
  '862cd3c6e674353dd53fb76801140f4e315776810497faf2079e5095c91bf25e',
  '1360132bc9b4ea9a29ce5d4783ce04b862d776fbc214d2083186fb228267d7ed',
  '6eb956ead5bc710d70c3511715bf1dab281314d4979ff4bd99d9d1785176655c',
  'ec8f1cb8dddca04865f59105f86e6b9741e4e2d6c1f3cab586bcaf48645fae0a',
  '54f25dd032cb8916b526f0a55888fdfd0fc9e685d622a112cd760424dc32c6ce',
  '388c5b99b75a8f9e8ee228eca5d81b3a0d96597a41710bbb69eea315b8a347fa',
  'f07c32a2bf46d5c84b403356f4183bfe0e310148d1585cc9a7fc1b9639a6cfd6',
  '22db52917f948a8f7285c51bb4ed93fd926449536a260d42752b3a076db187b2',
  'acabf035e0e8609208511343376865f8cb1c19fc4fa5a29dfd280b1e83fe8c0d',
  '0c78c333bc9f5f1b5537958688a7a0e692dc784efd5d07799be94bf1a2b9f522',
  '53ec892d92d3dd61689f834cd413d24867e226a555ef4644183cd96f33455e4b',
] as const;

function compatiblePackagedVersion(variant: BundledVariant, version: string): boolean {
  if (variant === 'nap-support') return previousSupportVersions.includes(version);
  return variant === 'napplet-discovery' && previousDiscoveryVersions.some(previous => previous === version) &&
    BUNDLED_FIXTURES['napplet-discovery'].domains.join(',') === 'relay,resource,theme,link,lists';
}
const PEER = 'bundled-unsigned-peer';
/** Built-in napplets save data under reserved identifiers, never presented as Nostr publisher identities. */
export const storedPublisher = ({source, publisher}: Pick<NappletDescriptor, 'source' | 'publisher'>): string =>
  source !== 'bundled' ? publisher : publisher === PEER ? 'f'.repeat(62) + 'fe' : 'f'.repeat(64);
export const builtInTitle = (publisher: string, appId: string): string | undefined =>
  publisher.startsWith('f'.repeat(62)) ? Object.values(BUNDLED_FIXTURES).find(entry => entry.appId === appId)?.title : undefined;
/** Built-in versions whose settings no saved list records. */
export const builtInSettings = Object.values(BUNDLED_FIXTURES).flatMap(({appId, aggregateHash, domains}) =>
  (domains as readonly string[]).includes('config') ? [{publisher: 'f'.repeat(64), appId, version: aggregateHash}] : []);
export function bundledDescriptor(variant: BundledVariant, number: number, instance = String(number)): NappletDescriptor {
  const fixture = variant === 'state-lab-other-publisher' ? 'state-lab' : variant;
  const entry = BUNDLED_FIXTURES[fixture];
  const alternate = variant === 'state-lab-other-publisher';
  return { id: `${variant}-${instance}`, title: fixture === 'napplet-discovery' ? entry.title : `${alternate ? 'State Lab Other Publisher' : entry.title} ${number}`,
    publisher: alternate ? PEER : 'bundled-unsigned-fixture', appId: entry.appId,
    // Preserve already-saved UX Lab descriptors; privileged namespaces use the aggregate below.
    version: fixture === 'ux-lab' ? entry.sha256 : entry.aggregateHash, source: 'bundled' };
}
export function bundledUXDescriptor(number: number): NappletDescriptor { return bundledDescriptor('ux-lab', number); }
export function initialTestWorkspace(): Workspace {
  const loaded = [1, 2, 3].reduce((state, number) => openNapplet(state, bundledUXDescriptor(number)), emptyWorkspace());
  return focusNapplet(loaded, 'ux-lab-1');
}
export class UnavailableBundledVersion extends Error {
  constructor() { super('Unavailable saved napplet'); }
}

export function resolveBundledSession(session: NappletDescriptor) {
  if (session.eventId !== undefined) throw new Error('Unavailable saved napplet');
  const variant = variants.find(value => session.id.startsWith(value + '-'));
  const number = variant === 'napplet-discovery' ? 1 : Number(session.title.match(/ ([1-9][0-9]*)$/)?.[1]);
  if (!variant || !Number.isSafeInteger(number)) throw new Error('Unavailable saved napplet');
  const instance = session.id.slice(variant.length + 1);
  if (instance !== String(number) && !uuid.test(instance)) throw new Error('Unavailable saved napplet');
  if (variant === 'ux-lab' && instance !== String(number)) throw new Error('Unavailable saved napplet');
  const expected = bundledDescriptor(variant, number, instance);
  const archivedFixture = ARCHIVED_FIXTURES.find(key => {
    const archived = BUNDLED_FIXTURES[key];
    return archived.appId === expected.appId && archived.aggregateHash === session.version;
  });
  if (session.title !== expected.title || session.publisher !== expected.publisher || session.appId !== expected.appId ||
      session.source !== expected.source || !/^[0-9a-f]{64}$/.test(session.version)) throw new Error('Unavailable saved napplet');
  if (session.version !== expected.version && !archivedFixture && !compatiblePackagedVersion(variant, session.version)) {
    throw new UnavailableBundledVersion();
  }
  // Archived labs keep their exact bytes. Compatible bundled descriptors use the packaged replacement.
  const fixture = archivedFixture ?? (variant === 'state-lab-other-publisher' ? 'state-lab' : variant);
  const entry = BUNDLED_FIXTURES[fixture];
  return Object.freeze({ fixture, ...(fixture === 'resource-lab' ? {resourceProfile:'hashtree-read-v1' as const} : {}), appId: entry.appId, version: entry.aggregateHash, domains: entry.domains,
    publisher: storedPublisher(session),
    instanceId: session.id });
}
export function assertBundledWorkspace(workspace: Workspace): void {
  for (const session of workspace.sessions) resolveBundledSession(session);
}

const HEX64 = /^[0-9a-f]{64}$/;
const validAppId = (value: string): boolean => value.length > 0 && value.trim() === value &&
  !/[\u0000-\u001f\u007f]/.test(value) && new TextEncoder().encode(value).byteLength <= 255;
function assertPublishedSession(session: NappletDescriptor): void {
  const snapshotId = snapshotEventId(session.appId);
  const root = rootPublisher(session.appId);
  const validPin = snapshotId ? snapshotId === session.eventId : root ? root === session.publisher : validAppId(session.appId);
  if (session.source !== 'published' || !uuid.test(session.id) || !HEX64.test(session.publisher) || !HEX64.test(session.version) ||
      !HEX64.test(session.eventId ?? '') || !validPin || session.title.length === 0 ||
      new TextEncoder().encode(session.title).byteLength > 128) throw new Error('Unavailable saved napplet');
}

/** Validate only the durable source claims; published rows are not verified artifacts until reopened. */
export function assertWorkspaceAvailability(workspace: Workspace): void {
  for (const session of [...workspace.sessions, ...(workspace.pins ?? []), ...(workspace.closed ?? [])]) {
    if (session.source === 'published') assertPublishedSession(session);
    else {
      try { resolveBundledSession(session); }
      catch (error) { if (!(error instanceof UnavailableBundledVersion)) throw error; }
    }
  }
}
