import type {CatalogHandler, CatalogSnapshot} from './routing-catalog.ts';

function signedField(handler: CatalogHandler, name: string) {
  const tags = handler.manifest.tags.filter(tag => tag[0] === name);
  return tags.length === 1 && tags[0]!.length === 2 ? tags[0]![1] : undefined;
}

/** Project verified named manifests without exposing publishers, local pins or preference records. */
export function publicCatalog(source: CatalogSnapshot, loadable: (handler: CatalogHandler) => boolean) {
  const visible = source.handlers.filter(handler => handler.manifest.kind === 35129 &&
    signedField(handler, 'd') === handler.appId && loadable(handler));
  const key = (handler: CatalogHandler) => JSON.stringify([handler.appId, handler.manifest.aggregateHash]);
  const counts = new Map<string, number>();
  for (const handler of visible) counts.set(key(handler), (counts.get(key(handler)) ?? 0) + 1);
  const entries = visible.filter(handler => counts.get(key(handler)) === 1);
  const identities = new Map(entries.map(handler => [handler, {dTag:handler.appId, aggregateHash:handler.manifest.aggregateHash}]));
  const roles = new Set<string>();
  const napplets = entries.map(handler => {
    const title = signedField(handler, 'title'), description = signedField(handler, 'description');
    const archetypes = handler.roles.map(role => {
      roles.add(role.archetype);
      const intents = role.conventions.map(convention => ({
        intent:convention.slice(convention.lastIndexOf('/') + 1), convention,
        // NAP-INTENT's signed i tag supplies names only. Catalog requires a known required flag.
        parameters:[],
      }));
      return {archetype:role.archetype, intents};
    });
    return {identity:identities.get(handler)!, ...(title && {title}), ...(description && {description}),
      requires:handler.manifest.requiredDomains, archetypes};
  });
  const handlers = [...roles].map(archetype => {
    const candidates = source.handlers.filter(handler => handler.roles.some(role => role.archetype === archetype));
    const saved = source.defaults.find(row => row.archetype === archetype);
    const selected = saved ? candidates.find(handler => handler.appId === saved.appId && handler.publisher === saved.publisher)
      : candidates.length === 1 ? candidates[0] : undefined;
    return {archetype, currentHandler:selected ? identities.get(selected) ?? null : null};
  });
  return {napplets, handlers};
}
