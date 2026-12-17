import {requireNativeModule} from 'expo';
import {readRelayDiagnostics} from '../network/relay-diagnostics';
import {rendererHistory} from './renderer-history';

interface Memory {
  appBytes: number | null;
  cpuMs: number | null;
  elapsedMs: number | null;
  rendererBytes: number | null;
  views: number | null;
  covered: number | null;
}

export async function readShellDiagnostics() {
  const host = requireNativeModule<{shellMemorySnapshot(): Promise<Memory>}>('HypergolicNappletHost');
  const memory = await host.shellMemorySnapshot();
  return {...memory, ...readRelayDiagnostics(), history: rendererHistory.snapshot(), sampledAt: Date.now()};
}
