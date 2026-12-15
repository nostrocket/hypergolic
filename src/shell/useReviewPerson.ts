import {useCallback, useContext, useEffect, useMemo, useState, useSyncExternalStore} from 'react';
import {AppState} from 'react-native';
import type {PublishedLaunchIcon} from '../napplets/verified-launch-metadata';
import type {NativeRegistration} from '../runtime/capability-protocol';
import {OwnerContext} from './IdentityOwnerContext';
import {readReviewPerson, type ReviewPerson} from './profile-review-person';

export type ReviewOrigin = Pick<NativeRegistration, 'user' | 'epoch'>;
type ReviewOptions = Readonly<{origin?: ReviewOrigin | undefined; avatar?: boolean; icon?: PublishedLaunchIcon | undefined}>;
type Opening = ReturnType<typeof captureOpening>;

function captureOpening(owner: React.ContextType<typeof OwnerContext>) {
  return {owner, authority: owner?.transition.sessionAuthority()};
}

function requireActive(opening: Opening, pubkey: string, user?: string, epoch?: number) {
  const {authority, owner} = opening;
  if (!authority || AppState.currentState !== 'active') throw Error('Profile review unavailable');
  if (user !== undefined && (authority.user !== user || authority.epoch !== epoch)) throw Error('Review identity changed');
  authority.assertActive();
  if (owner?.hardBlocks && !owner.hardBlocks.allows(authority.user, pubkey)) throw Error('Publisher blocked');
}

function reviewActive(opening: Opening, pubkey: string, user?: string, epoch?: number) {
  try { requireActive(opening, pubkey, user, epoch); return true; }
  catch { return false; }
}

export function useReviewPerson(pubkey: string, {origin, avatar = false, icon}: ReviewOptions = {}) {
  const owner = useContext(OwnerContext);
  const [opening] = useState(() => captureOpening(owner));
  const user = origin?.user, epoch = origin?.epoch;
  const subscribe = useCallback((notify: () => void) => {
    const release = opening.owner?.transition.subscribe(notify);
    const unblock = opening.owner?.hardBlocks?.subscribe(notify);
    const app = AppState.addEventListener('change', notify);
    return () => { release?.(); unblock?.(); app.remove(); };
  }, [opening]);
  const visible = useSyncExternalStore(subscribe,
    () => owner === opening.owner && reviewActive(opening, pubkey, user, epoch));
  const scope = useMemo(() => ({pubkey, user, epoch, icon, avatar, visible}), [pubkey, user, epoch, icon, avatar, visible]);
  const [resolved, setResolved] = useState<{scope: typeof scope; person?: ReviewPerson; artwork?: string}>();
  useEffect(() => {
    const media = opening.owner?.launchReviewMedia;
    if (!scope.visible || !media) return;
    const controller = new AbortController();
    const {signal} = controller;
    const active = () => {
      if (signal.aborted) throw Error('Profile review closed');
      requireActive(opening, scope.pubkey, scope.user, scope.epoch);
    };
    const update = (value: {person: ReviewPerson} | {artwork: string}) => {
      active();
      setResolved(latest => ({...(latest?.scope === scope ? latest : {scope}), ...value}));
    };
    void readReviewPerson(scope.pubkey, media, signal, active, person => update({person}), scope.avatar).catch(() => {});
    if (scope.icon) {
      void media.readIcon(scope.icon, signal).then(artwork => update({artwork})).catch(() => {});
    }
    return () => controller.abort();
  }, [opening, scope]);
  return visible && resolved?.scope === scope ? resolved : undefined;
}
