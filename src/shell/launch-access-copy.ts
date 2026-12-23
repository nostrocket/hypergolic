import {publishedAppLabel} from '../napplets/published-identity.ts';
import {capabilityText} from '../runtime/capability-registry.ts';

export const LEGACY_MANIFEST_NOTICE = 'This release uses an older publication format. Hypergolic verified its signature and checked its HTML against the hash in the signed file listing. Opening it uses legacy compatibility.';

/** Details for compact access sheets that otherwise list only protocol domain names. */
export function reviewedAccessDetails(required: readonly string[], optional: readonly string[]) {
  const requested = new Set([...required, ...optional]);
  return ['identity', 'lists', 'outbox', 'relay', 'catalog', 'system', 'resource', 'media', 'cvm'].filter(domain => requested.has(domain))
    .map(domain => capabilityText(domain)!.access);
}

/** Publisher declarations are requests, never grants or proof of safety. */
export function launchAccessCopy(domain: string, unavailable: boolean) {
  const known = capabilityText(domain);
  return { name: known?.name ?? `Unrecognized capability · ${publishedAppLabel(domain)}`, description: unavailable
    ? 'Unavailable in Hypergolic. This access will not be granted; features that need it will not work.'
    : known?.access ?? 'Unrecognized capability declared by the publisher. Availability and behavior are not confirmed.' };
}
