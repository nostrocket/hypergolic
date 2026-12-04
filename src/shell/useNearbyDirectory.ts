import {useCallback, useEffect, useRef, useState} from 'react';
import {getNeighborCatalog} from '../neighbor/catalog-native';
import type {NeighborCatalog} from '../neighbor/catalog';
import type {NeighborOwner} from '../neighbor/catalog-types';
import {refreshNearbyConnections, subscribeNearbySettings} from '../neighbor/link-service';
import type {IdentityTransition} from '../security/identity-transition';
import {failure, type Directory, type Failure, type Usage} from './nearby-model';

export type Write = (catalog: NeighborCatalog, owner: NeighborOwner) => Promise<unknown>;
export type Act = (write: Write, onSaved?: () => void) => Promise<boolean>;
interface State {directory: Directory | null; usage: Usage | null; problem: Failure | null; busy: boolean}

async function read(owner: NeighborOwner) {
  owner.assertActive();
  const catalog = await getNeighborCatalog();
  // Storage totals are optional detail: a failed count never hides the directory.
  const [directory, usage] = await Promise.all([catalog.management(owner), catalog.storageUsage(owner).catch(() => null)]);
  owner.assertActive();
  return {directory, usage};
}

/**
 * The saved Nearby directory for this account. A failed write sets `problem` with a retry; the surface that
 * raised it shows it and calls `clear` when it closes or the person tries again.
 */
export function useNearbyDirectory(transition: IdentityTransition) {
  const [owner] = useState(() => transition.sessionAuthority());
  const [state, setState] = useState<State>({directory: null, usage: null, problem: null, busy: false});
  const lifetime = useRef<{pending: boolean; read: number} | null>(null);
  const retry = useRef<(() => void) | null>(null);
  const reloading = useRef<() => Promise<void>>(async () => {});
  const reload = useCallback(async () => {
    const token = lifetime.current;
    if (!token) return;
    const sequence = ++token.read;
    await read(owner).then(next => {
      if (lifetime.current === token && sequence === token.read) setState(old => ({...old, ...next}));
    }, () => {
      if (lifetime.current !== token || sequence !== token.read) return;
      retry.current = () => { void reloading.current(); };
      setState(old => ({...old, problem: failure('Nearby settings could not be loaded.', 'retry')}));
    });
  }, [owner]);
  useEffect(() => { reloading.current = reload; }, [reload]);
  useEffect(() => {
    lifetime.current = {pending: false, read: 0};
    const stop = subscribeNearbySettings(() => { void reload(); });
    void reload();
    return () => { lifetime.current = null; stop(); };
  }, [reload]);

  const clear = useCallback(() => {
    retry.current = null;
    setState(old => old.problem ? {...old, problem: null} : old);
  }, []);
  const act: Act = async (write, onSaved) => {
    const token = lifetime.current;
    if (!token || token.pending) return false;
    token.pending = true;
    clear();
    setState(old => ({...old, busy: true}));
    let saved = false;
    try {
      owner.assertActive();
      await write(await getNeighborCatalog(), owner);
      saved = true;
      owner.assertActive();
      await refreshNearbyConnections(owner);
    } catch {
      if (lifetime.current === token) {
        retry.current = saved ? () => { void refreshNearbyConnections(owner).then(reload, () => {}); } : () => { void act(write, onSaved); };
        setState(old => ({...old, problem: failure(saved ? 'Saved on this phone. Connection updates are pending.' : 'Couldn’t save this change.', 'retry')}));
      }
    } finally {
      token.pending = false;
      if (lifetime.current === token) {
        if (saved) onSaved?.();
        setState(old => ({...old, busy: false}));
        await reload();
      }
    }
    return saved;
  };
  /** Creates a neighborhood and returns its key, or null when it was not saved or already existed. */
  async function create(name: string, autoAccept: boolean) {
    const before = new Set(state.directory?.rooms.map(room => room.channelKey));
    if (!await act((catalog, user) => catalog.createManaged(user, name, autoAccept))) return null;
    const next = await read(owner).catch(() => null);
    return next?.directory.rooms.find(room => !before.has(room.channelKey))?.channelKey ?? null;
  }
  /** Repeats whatever failed last: the load, the connection update or the write itself. */
  const again = () => { const run = retry.current; clear(); run?.(); };
  return {owner, state, act, create, reload, clear, again};
}
export type NearbyDirectory = ReturnType<typeof useNearbyDirectory>;
