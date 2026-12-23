import {REVIEWED_DATA_ACCESS, REVIEWED_DATA_DOMAINS} from '../runtime/reviewed-data-access.ts';
import {meetsProfile, type SelectedProfiles} from '../runtime/capability-protocol.ts';
import {CVM_DIRECT_PROFILE, CVM_DIRECTORY_PROFILE} from '../cvm/cvm-profile.ts';
import { verifiedLaunchMetadata } from './verified-launch-metadata.ts';
import {captureLegacyReadOnly, LEGACY_READ_ONLY_PROFILE} from './legacy-read-only.ts';
import {appDataContextForArtifact} from '../app-data/app-data-source.ts';
import type { NappletDescriptor } from '../shell/workspace.ts';
import { assertVerifiedNappletAdmission, publishedCapabilityCompatibility, type VerifiedNappletAdmission } from './first-open-consent.ts';
import { assertVerifiedArtifact, type VerifiedNappletArtifact } from './verified-artifact.ts';
import {verifiedPublicationIdentity} from './verified-publication-identity.ts';

const HEX64 = /^[0-9a-f]{64}$/;
const SESSION = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const HANDLE = /^[A-Za-z0-9-]{1,80}$/;

export class PublishedHostInputError extends Error {
  readonly code = 'PUBLISHED_HOST_INPUT_FAILED';
  constructor() { super('The published napplet session could not be prepared'); this.name = 'PublishedHostInputError'; }
}
const fail = (): never => { throw new PublishedHostInputError(); };

function claims(artifact: VerifiedNappletArtifact) {
  return { ...verifiedPublicationIdentity(artifact.manifest), publisher: artifact.manifest.pubkey, version: artifact.aggregateHash,
    eventId: artifact.manifest.eventId, htmlHash: artifact.htmlHash };
}

/** Create the exact durable pin only after signature and HTML verification. */
export function descriptorForPublishedArtifact(artifactInput: unknown, sessionId: string): NappletDescriptor {
  assertVerifiedArtifact(artifactInput);
  const artifact: VerifiedNappletArtifact = artifactInput;
  if (!SESSION.test(sessionId)) return fail();
  const verified = claims(artifact);
  const {icon} = verifiedLaunchMetadata(artifact);
  return Object.freeze({ ...(icon ? {icon} : {}), id: sessionId, title: verified.title, publisher: verified.publisher, appId: verified.appId,
    version: verified.version, source: 'published', eventId: verified.eventId });
}

/** Trusted app-only native prop: both hosts bind capabilities to the one-use artifact claim. */
export function publishedHostInput(artifactInput: unknown, admissionInput: unknown,
  descriptor: NappletDescriptor, authority: Readonly<{ user: string; epoch: number; assertActive(): void }>,
  handle: string, networkRelays: readonly string[] = []): string {
  assertVerifiedArtifact(artifactInput);
  const artifact: VerifiedNappletArtifact = artifactInput;
  assertVerifiedNappletAdmission(admissionInput, artifact);
  const admission: VerifiedNappletAdmission = admissionInput;
  try { authority.assertActive(); } catch { return fail(); }
  const verified = claims(artifact);
  if (!HEX64.test(authority.user) || !Number.isSafeInteger(authority.epoch) || authority.epoch < 0 ||
      !HANDLE.test(handle) || !SESSION.test(descriptor.id) || descriptor.source !== 'published' ||
      descriptor.publisher !== verified.publisher || descriptor.appId !== verified.appId ||
      descriptor.version !== verified.version || descriptor.eventId !== verified.eventId ||
      admission.publisher !== verified.publisher || admission.appId !== verified.appId ||
      admission.eventId !== verified.eventId) return fail();
  const domains = [...admission.domains].sort();
  const expected = publishedCapabilityCompatibility(artifact.manifest.requiredDomains,
    artifact.manifest.optionalDomains, admission.supportProfile).domains;
  if (domains.length !== expected.length || domains.some((domain, index) => domain !== expected[index])) return fail();
  const appData=appDataContextForArtifact(artifact,domains,networkRelays);
  if (descriptor.legacyReadOnly && (descriptor.legacyReadOnlyUser !== authority.user || verified.kind !== 35129)) return fail();
  const legacyReadOnly = descriptor.legacyReadOnly === true ? captureLegacyReadOnly({
    profile: LEGACY_READ_ONLY_PROFILE, consent: true, eventId: verified.eventId, htmlHash: verified.htmlHash, relays: networkRelays,
  }, verified, domains) : undefined;
  const support = admission.supportProfile === 'before-cvm-directory' || admission.supportProfile === 'before-reviewed-data' ? 'current' : admission.supportProfile;
  const mediaProfile = domains.includes('media') && ['current','before-background','before-progressive','before-v060','before-catalog',
    'before-count','before-neighbor','before-gamepad','before-fs','before-lists'].includes(support)
    ? support === 'current' ? 'owners-background-audio-v1'
      : support === 'before-background' ? 'owners-progressive-audio-v1'
      : support === 'before-progressive' ? 'owners-foreground-v1' : 'finite-live-mp3-v1'
    : undefined;
  const identity = verified.kind === 15129 ? {root:verified.root} : verified.kind === 5129 ? {snapshot:verified.snapshot} : {};
  // A CVM-only review change preserves the other reviewed capabilities verbatim.
  const profile = support;
  const liveMediaProfiles = ['current', 'before-background', 'before-progressive', 'before-v060', 'before-catalog', 'before-count', 'before-neighbor', 'before-gamepad', 'before-fs', 'before-lists'];
  const cvmProfiles = [...liveMediaProfiles, 'before-live'];
  const socialProfiles = [...cvmProfiles, 'before-cvm'];
  const profiles: SelectedProfiles = {
    ...(['current','before-background','before-progressive'].includes(profile) && domains.includes('fs') ? {fsProfile:'documents-tree-v1'} : {}),
    ...(['current','before-background','before-progressive','before-v060'].includes(profile) && domains.includes('resource') ? {resourceProfile:'hashtree-read-v1'} : {}),
    ...(mediaProfile ? {mediaProfile} : {}),
    ...(admission.supportProfile === 'current' && REVIEWED_DATA_DOMAINS.some(domain => domains.includes(domain)) ? {dataAccessProfile:REVIEWED_DATA_ACCESS} : {}),
    ...(cvmProfiles.includes(profile) && domains.includes('cvm') ? {
      cvmProfile: admission.supportProfile !== 'before-cvm-directory' && profile === 'current' ? CVM_DIRECTORY_PROFILE : CVM_DIRECT_PROFILE,
    } : {}),
    ...(socialProfiles.includes(profile) && meetsProfile('commonProfile', domains) ? {commonProfile: 'social-v1'} : {}),
  };
  const configuration = JSON.stringify({
    sessionId: descriptor.id, epoch: authority.epoch, user: authority.user, publisher: verified.publisher,
    appId: verified.appId, version: verified.version, instanceId: descriptor.id, fixture: 'published', domains, ...identity,
    ...(legacyReadOnly ? {legacyReadOnly} : {}),
    ...(appData ? {appData} : {}),
    ...profiles,
  });
  try { authority.assertActive(); } catch { return fail(); }
  admission.assertActive();
  return JSON.stringify({ sessionId: descriptor.id, publisher: verified.publisher, appId: verified.appId,
    eventId: verified.eventId, version: verified.version, htmlHash: verified.htmlHash,
    ...(artifact.manifest.format === 'nip-5d' ? {manifestFormat:artifact.manifest.format} : {}), ...identity,handle, configuration });
}
