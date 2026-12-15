import type {NativeRegistration} from '../runtime/capability-protocol.ts';
import {rootPublisher, routingAppLabel, snapshotEventId} from '../napplets/published-identity.ts';
import type {CatalogHandler, CatalogSnapshot, HandlerRole} from './routing-catalog.ts';
import {namedIntentId, type IntentRequest} from './routing-contract.ts';

export const publishedIntentId = (publisher: string, appId: string): string =>
  snapshotEventId(appId) || rootPublisher(appId) ? routingAppLabel(appId) : namedIntentId(publisher, appId);

export const handlerIntentId = (handler: CatalogHandler): string => handler.manifest.format === 'nip-5d'
  ? publishedIntentId(handler.publisher, handler.appId) : handler.appId;

// These conventions have a known parameter name. Never infer requirements from
// payload data, or assume all names in an advertisement are required.
const openParameters = new Map([
  ['napplet:profile/open', 'pubkey'],
  ['napplet:note/open', 'target'],
]);

export function supportsConvention(role: HandlerRole, convention: string): boolean {
  if (!role.conventions.includes(convention)) return false;
  const parameter = openParameters.get(convention);
  if (!parameter || !role.contracts) return true; // Legacy INC advertises only topics.
  return role.contracts.some(contract => contract.convention === convention && contract.params.includes(parameter));
}

// Legacy callers could address a specific advertised topic before parameter
// conventions existed. Limit that behavior to an exact, verified source.
function legacyAddressed(catalog: CatalogSnapshot, source: NativeRegistration, request: IntentRequest) {
  return source.fixture === 'published' && request.handler !== undefined && request.handler !== 'choose' &&
    request.handler !== 'default' && catalog.handlers.some(item => item.manifest.format === 'legacy-path' &&
      item.publisher === source.publisher && item.appId === source.appId && item.version === source.version);
}

export function compatible(handler: CatalogHandler, request: IntentRequest, catalog: CatalogSnapshot, source: NativeRegistration): boolean {
  const role = handler.roles.find(value => value.archetype === request.archetype);
  return Boolean(role && request.convention === `napplet:${request.archetype}/${request.action}` &&
    (supportsConvention(role, request.convention) ||
      (handlerIntentId(handler) === request.handler && role.conventions.includes(request.convention) &&
        legacyAddressed(catalog, source, request))));
}

export function selectIntent(catalog: CatalogSnapshot, request: IntentRequest, source: NativeRegistration) {
  const chooser = request.handler === 'choose';
  const explicit = request.handler !== undefined && !chooser && request.handler !== 'default';
  const addressed = explicit ? catalog.handlers.filter(handler => handlerIntentId(handler) === request.handler &&
    handler.roles.some(role => role.archetype === request.archetype)) : catalog.handlers;
  if (explicit && addressed.length > 1) return {error: 'ambiguous handler'} as const;
  const candidates = addressed.filter(handler => compatible(handler, request, catalog, source));
  if (!candidates.length) return {error: 'no handler'} as const;
  const preferred = catalog.defaults.find(value => value.archetype === request.archetype);
  const applicable = !explicit && !chooser && preferred
    ? candidates.find(handler => handler.publisher === preferred.publisher && handler.appId === preferred.appId) : undefined;
  const selected = chooser ? null : applicable ?? (candidates.length === 1 ? candidates[0]! : null);
  const recommendation = !chooser && !selected && request.handlerHint
    ? candidates.find(handler => handler.manifest.kind === 35129 && handler.manifest.format === 'nip-5d' &&
      handlerIntentId(handler) === request.handlerHint!.address) : undefined;
  return {candidates, selected, recommendation, applicable};
}
