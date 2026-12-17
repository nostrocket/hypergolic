import type {RelaySettingsSnapshot} from './relay-settings.ts';
import type {NappletDescriptor} from '../shell/workspace.ts';

function sameOrder(first:readonly string[], next:readonly string[]) {
  return first.length===next.length && first.every((relay,index)=>relay===next[index]);
}

/** Only the revision leaves the trusted settings owner. */
function createDiscoveryRelayScope() {
  const listeners = new Set<() => void>();
  let revision = 0;
  return Object.freeze({
    getSnapshot: () => revision,
    subscribe(listener:() => void) {
      listeners.add(listener);
      return () => {listeners.delete(listener);};
    },
    settingsChanged(previous:RelaySettingsSnapshot,next:RelaySettingsSnapshot) {
      if (sameOrder(previous.lookupRelays,next.lookupRelays) && sameOrder(previous.networkRelays,next.networkRelays)) return;
      revision++;
      for (const listener of listeners) {
        try {listener();} catch { /* A UI listener cannot reject a saved setting. */ }
      }
    },
  });
}

export const discoveryRelayScope = createDiscoveryRelayScope();
export function usesDiscoveryRelayScope(session: Pick<NappletDescriptor,'appId'|'source'>) {
  return session.source === 'bundled' && session.appId === 'napplet-discovery';
}
