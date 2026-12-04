import { countWire, CountRequestError, readCountReply, unavailableCount, type CountRequest, type CountResult } from './count-contract.ts';
import { normalizeRelayUrl } from '../network/relay-settings.ts';

export interface CountPort {
  newInstanceId(): string;
  countRelay(token: string, operation: string, url: string, wire: string, subscription: string): Promise<string[]>;
  cancelPublishedRelay(operation: string): void;
}

export function createCountService(port: CountPort, destinations: () => readonly string[]) {
  return async (token: string, request: CountRequest, signal: AbortSignal, active: () => void): Promise<CountResult> => {
    active();
    if (signal.aborted) return {ok: false, error: 'policy-denied'};
    const unavailable = unavailableCount(request.options);
    const relay = destinations()[0];
    if (!relay) return unavailable;
    const operation = port.newInstanceId();
    const cancel = () => port.cancelPublishedRelay(operation);
    signal.addEventListener('abort', cancel, {once: true});
    try {
      const url = normalizeRelayUrl(relay);
      const subscription = 'count_' + operation.replaceAll('-', '');
      const wire = countWire(subscription, request);
      const frames = await port.countRelay(token, operation, url, wire, subscription);
      active();
      if (signal.aborted) return {ok: false, error: 'policy-denied'};
      const last = frames.at(-1);
      if (typeof last !== 'string' || last.length > 4096) return unavailable;
      return readCountReply(JSON.parse(last), subscription, request.options);
    } catch (error) {
      // Release the single-use native ticket if validation failed before the transport claimed it.
      cancel();
      active();
      if (signal.aborted) return {ok: false, error: 'policy-denied'};
      return error instanceof CountRequestError ? {ok: false, error: error.code} : unavailable;
    } finally {
      signal.removeEventListener('abort', cancel);
    }
  };
}
