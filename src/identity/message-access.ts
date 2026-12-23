import type {NativeRegistration} from '../runtime/capability-protocol.ts';
import {key, owner, type IdentityListOwner} from './permission-owner.ts';

type App = Readonly<{publisher: string; appId: string}>;
type NappletRevision = App & Readonly<{id: string; version: string}>;
type Origin = Pick<NativeRegistration, 'sessionId' | 'epoch'>;
/** The cards and Home pins of the active account. */
export type OpenNapplets = Readonly<{epoch: number; cards: readonly NappletRevision[]; pins: readonly NappletRevision[]}>;
export type MessageReader = App & Readonly<{user: string; version: string}>;
const sameApp = (a: App, b: App) => a.publisher === b.publisher && a.appId === b.appId;

/** Message access allowed for one card. It is never stored: closing the card, changing the account or restarting ends it. */
export function createTemporaryMessageAccess() {
  let grants: readonly Readonly<{owner: IdentityListOwner; epoch: number}>[] = [];
  let open: OpenNapplets | null = null;
  const forCard = (value: IdentityListOwner, origin: Origin) => owner({...value, card: origin.sessionId});
  return Object.freeze({
    owners: () => grants.map(grant => grant.owner),
    holds: (value: IdentityListOwner, origin: Origin) => value.version !== undefined &&
      grants.some(grant => grant.epoch === origin.epoch && key(grant.owner) === key(forCard(value, origin))),
    allow(value: IdentityListOwner, origin: Origin) { grants = [...grants, {owner: forCard(value, origin), epoch: origin.epoch}]; },
    /** Revoking a remembered version ends temporary access for the same napplet too. */
    revoke(value: IdentityListOwner) { if (value.version) grants = grants.filter(grant => !sameApp(grant.owner, value)); },
    clear() { grants = []; },
    /** Follows the workspace, with null while no account is active. Reports whether any access ended. */
    follow(next: OpenNapplets | null): boolean {
      open = next;
      const kept = grants.filter(({owner: value, epoch}) => next?.epoch === epoch &&
        next.cards.some(card => card.id === value.card && card.version === value.version && sameApp(card, value)));
      const ended = kept.length !== grants.length;
      grants = kept;
      return ended;
    },
    /** A remembered version is replaced once another version of the same napplet is open or pinned in its place. */
    replaced(remembered: readonly IdentityListOwner[], user: string) {
      const revisions = [...open?.cards ?? [], ...open?.pins ?? []];
      return remembered.find(grant => {
        if (grant.version === undefined || grant.user !== user) return false;
        const present = revisions.filter(item => sameApp(item, grant));
        return present.length > 0 && !present.some(item => item.version === grant.version);
      });
    },
  });
}
export const readsMessages = (owners: readonly IdentityListOwner[], napplet: MessageReader) =>
  owners.some(value => value.version === napplet.version && value.user === napplet.user && sameApp(value, napplet));
