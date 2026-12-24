import {naddrEncode} from 'nostr-tools/nip19';
import {readPackagedPublication, type PackagedPublication} from '../napplets/packaged-publication.ts';
import {verifiedPublicationIdentity} from '../napplets/verified-publication-identity.ts';
import {modernRoles, type CatalogHandler, type CatalogSnapshot} from './routing-catalog.ts';
import {supportsConvention} from './intent-selection.ts';

export type PackagedChoice = Readonly<{
  title: string; publisher: string; appId: string; eventId: string; address: string; roles: readonly string[];
}>;

/** Read only local, verified metadata. Opening and registering a choice take a separate user action. */
export async function packagedChoices(entries: readonly PackagedPublication[], signal: AbortSignal) {
  const active = () => { if (signal.aborted) throw new Error('Cancelled'); };
  const choices = await Promise.all(entries.map(async ({signedEvent, eventId}): Promise<PackagedChoice | undefined> => {
    active();
    try {
      if (!signedEvent || typeof signedEvent !== 'object' || !('pubkey' in signedEvent) ||
          typeof signedEvent.pubkey !== 'string' || !('tags' in signedEvent) || !Array.isArray(signedEvent.tags)) return;
      const identifier = signedEvent.tags.find(tag => Array.isArray(tag) && tag[0] === 'd')?.[1];
      if (typeof identifier !== 'string') return;
      const address = naddrEncode({kind:35129, pubkey:signedEvent.pubkey, identifier});
      const artifact = await readPackagedPublication(entries, address, eventId, active);
      if (!artifact) return;
      const {title, appId} = verifiedPublicationIdentity(artifact.manifest);
      const roles = modernRoles(artifact.manifest).flatMap(role => role.conventions.some(value =>
        supportsConvention(role, value)) ? [role.archetype] : []);
      if (!roles.length) roles.push('chat'); // Scratch only: Shortwave handles no shared task.
      if (roles.length) return {title, publisher:artifact.manifest.pubkey, appId, eventId, address, roles};
    } catch { active(); } // An invalid package cannot hide independently installed choices.
  }));
  return choices.filter(choice => choice !== undefined);
}

const labels = new Map([['profile', 'View profiles'], ['note', 'Read notes']]);

export function defaultTasks(snapshot: CatalogSnapshot, packaged: readonly PackagedChoice[]) {
  const available = packaged.filter(choice => !snapshot.handlers.some(handler =>
    handler.publisher === choice.publisher && handler.appId === choice.appId));
  const roles = new Set([...snapshot.handlers.flatMap(handler => handler.roles.map(role => role.archetype)),
    ...available.flatMap(choice => choice.roles)]);
  return [...roles].sort().map(role => {
    const handlers = snapshot.handlers.filter(handler => handler.roles.some(value => value.archetype === role));
    const preferred = snapshot.defaults.find(value => value.archetype === role);
    const selected = handlers.find(handler => handler.publisher === preferred?.publisher && handler.appId === preferred.appId);
    return {role, title:labels.get(role) ?? role, selected, handlers, packaged:available.filter(choice => choice.roles.includes(role))};
  });
}

export function taskActions(handler: CatalogHandler, role: string) {
  const entry = handler.roles.find(value => value.archetype === role);
  return entry?.conventions.flatMap(value => supportsConvention(entry, value) ? [value.split('/')[1]!] : []) ?? [];
}
