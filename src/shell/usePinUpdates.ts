import {useEffect, useSyncExternalStore} from 'react';
import {AppState} from 'react-native';
import type {RuntimeOwner} from '../runtime/runtime-owner';
import {NO_UPDATES} from '../napplets/pin-updates';
import type {Workspace} from './workspace';

const empty = () => NO_UPDATES;
const noop = () => undefined;
const subscribe = () => noop;

export function usePinUpdates(runtime: RuntimeOwner | null, workspace: Workspace, identityKey: string | undefined, enabled: boolean) {
  const service = runtime?.pinUpdates;
  const state = useSyncExternalStore(service?.subscribe ?? subscribe, service?.getSnapshot ?? empty);
  useEffect(() => {
    if (!service) return;
    service.start();
    return () => service.stop();
  },[service,identityKey]);
  useEffect(() => {
    if (!service) return;
    service.foreground(enabled && AppState.currentState === 'active');
    const listener = AppState.addEventListener('change', value => service.foreground(enabled && value === 'active'));
    return () => listener.remove();
  },[service,enabled,identityKey]);
  const visible = new Set(workspace.pins);
  const entries = state.entries.filter(entry => visible.has(entry.pin));
  return {...state,entries,checkNow:service?.checkNow ?? noop,setManualOnly:service?.setManualOnly ?? noop};
}
