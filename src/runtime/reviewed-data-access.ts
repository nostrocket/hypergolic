import {CAPABILITY_PROFILES} from './capability-definition.ts';

export const [REVIEWED_DATA_ACCESS] = CAPABILITY_PROFILES.dataAccessProfile.values;

export const REVIEWED_DATA_FINGERPRINTS = Object.freeze({
  identity: 'scoped-identity-data-v1',
  lists: 'public-private-list-mutations-v2',
  outbox: 'durable-outbox-v1',
  relay: 'encrypted-relay-v1',
} satisfies Record<typeof CAPABILITY_PROFILES.dataAccessProfile.anyOf[number], string>);
type ReviewedDataDomain = keyof typeof REVIEWED_DATA_FINGERPRINTS;
export const REVIEWED_DATA_DOMAINS = Object.freeze(Object.keys(REVIEWED_DATA_FINGERPRINTS) as ReviewedDataDomain[]);

type DataRegistration = Readonly<{fixture: string; domains: readonly string[]; dataAccessProfile?: typeof REVIEWED_DATA_ACCESS}>;
export function allowsReviewedData(registration: DataRegistration, domain: ReviewedDataDomain): boolean {
  return registration.fixture === 'published' && registration.dataAccessProfile === REVIEWED_DATA_ACCESS &&
    registration.domains.includes(domain);
}

/** A durable task can outlive its registration. Verify the persisted review for its domain. */
export function hasReviewedDataFingerprint(review: string | undefined, domain: ReviewedDataDomain): boolean {
  if (!review) return false;
  const matches = (part: unknown) => {
    if (typeof part !== 'string') return false;
    const snapshot: unknown = JSON.parse(part);
    if (!snapshot || typeof snapshot !== 'object' || !('profile' in snapshot) || !('domains' in snapshot)) return false;
    return typeof snapshot.profile === 'string' && snapshot.profile.split('/').includes(REVIEWED_DATA_FINGERPRINTS[domain]) &&
      Array.isArray(snapshot.domains) && snapshot.domains.includes(domain);
  };
  try {
    const snapshot: unknown = JSON.parse(review);
    return Array.isArray(snapshot) ? snapshot.length === 2 && snapshot.some(matches) : matches(review);
  } catch { return false; }
}
