import type {RelaySubscribeRequest, RelaySubscriptionMessage} from '../network/relay-subscription-contract.ts';

import {NAP_CATALOGUE} from './nap-catalogue.ts';
import {IDENTITY_OPERATIONS, STORAGE_OPERATIONS} from './capability-protocol.ts';
import {COMMON_OPERATIONS} from '../common/common-contract.ts';
import {FILE_OPERATIONS} from '../files/documents.ts';

const publicOperations = new Set<string>([
  ...IDENTITY_OPERATIONS, ...STORAGE_OPERATIONS, ...COMMON_OPERATIONS, ...FILE_OPERATIONS.map(op => 'fs.' + op),
  'catalog.get', 'count.query', 'relay.query', 'outbox.query', 'outbox.getEvent', 'outbox.resolveRelays',
  'system.naps', 'system.services', 'system.relays', 'system.eventCache', 'system.media',
  'system.nappletStorage', 'system.scopes', 'system.scope',
]);

const hostFailureCodes = new Set([
  'invalid-session', 'bridge-unavailable', 'fixture-integrity', 'artifact-integrity',
  'gamepad-isolation', 'runtime-bootstrap', 'runtime-timeout', 'frame-navigation', 'webview-update-required',
]);
const publicDomains = new Set(NAP_CATALOGUE.map(row => row.domain));
function domainSummary(domains: readonly string[]) {
  const named = domains.filter(domain => publicDomains.has(domain));
  const unknown = domains.length - named.length;
  if (unknown) named.push(unknown + ' unrecognized');
  return named.join(', ') || 'none';
}

export interface DiagnosticEntry {
  id: number;
  elapsed: number;
  title: string;
  detail: string;
  hostname?: string;
  networkSettings?: boolean;
}

export function createNappletDiagnostics(now = Date.now) {
  const start = now();
  let sequence = 0;
  const entries: DiagnosticEntry[] = [];
  function add(title: string, detail: string, extra?: Pick<DiagnosticEntry, 'hostname' | 'networkSettings'>) {
    const entry = {id: ++sequence, elapsed: Math.max(0, now() - start), title, detail, ...extra};
    if (entries.length >= 64) entries.shift();
    entries.push(entry);
    return entry;
  }
  add('Recording started', 'Collecting local diagnostics for this publication.');
  return {
    snapshot: () => entries.map(entry => ({...entry})),
    verified(required: readonly string[], optional: readonly string[], granted: readonly string[]) {
      const grantedDomains = new Set(granted);
      const unavailable = [...new Set([...required, ...optional])].filter(domain => domain !== 'shell' && !grantedDomains.has(domain));
      add('Publication verified', 'The signed manifest and pinned HTML passed verification.');
      add('Capability access', [
        'Required: ' + domainSummary(required), 'Optional: ' + domainSummary(optional),
        'Granted: ' + domainSummary(granted), 'Unavailable: ' + domainSummary(unavailable),
      ].join('\n'));
    },
    hostError(code?: string) {
      const detail = code && hostFailureCodes.has(code) ? code : 'The native host stopped this document.';
      add('Host failed', detail);
    },
    openFailed: () => add('Open failed', 'The shell could not prepare the pinned document.'),
    requestFailed(type: unknown, unavailable = false) {
      const domain = typeof type === 'string' && type.length <= 128 ? type.split('.', 1)[0] : undefined;
      const label = typeof type === 'string' && publicOperations.has(type) ? type :
        domain && publicDomains.has(domain) ? domain : 'Unknown domain';
      add(unavailable ? 'Unsupported or invalid operation' : 'Capability request failed', label);
    },
    ready: () => add('Host ready', 'The native host reported the document ready.'),
    resource() {
      const entry = add('Resource request pending', 'Waiting for the resource broker.');
      return (ok: boolean) => {
        entry.title = ok ? 'Resource request completed' : 'Resource request failed';
        entry.detail = 'Elapsed ' + Math.max(0, now() - start - entry.elapsed) + ' ms.';
      };
    },
    relay(request: RelaySubscribeRequest, original?: unknown) {
      let hostname: string | undefined;
      try { if (request.relay) hostname = new URL(request.relay).hostname; } catch { /* Omit invalid destinations. */ }
      const first = request.filters[0];
      const kind = Array.isArray(first?.kinds) ? first.kinds[0] : undefined;
      const filters = original && typeof original === 'object' && 'filters' in original ? original.filters : undefined;
      const requested = Array.isArray(filters) ? filters[0]?.limit : undefined;
      const scope = [typeof kind === 'number' && 'Kind ' + kind, Number.isSafeInteger(requested) && 'Requested limit ' + requested, typeof first?.limit === 'number' && 'Host filter limit ' + first.limit].filter(Boolean).join(' · ');
      const entry = add('Relay request', scope, {hostname});
      let count = 0;
      return {
        rejected(destination: boolean) {
          entry.title = destination ? 'Relay destination denied' : 'Relay request rejected';
          entry.detail = [scope, destination ? 'This destination is outside the configured relay list.' : 'The shell declined this subscription.'].filter(Boolean).join('\n');
          entry.networkSettings = destination;
        },
        observe(message: RelaySubscriptionMessage) {
          if (message.type === 'relay.event') { count++; entry.detail = scope + '\n' + count + ' events observed'; return; }
          const title = message.type === 'relay.eose' ? 'Stored events complete' : message.reason === 'relay timeout' ? 'Relay timed out' : 'Relay stream closed';
          add(title, [scope, count + ' events observed'].filter(Boolean).join('\n'), {hostname});
        },
      };
    },
  };
}
export type NappletDiagnostics = ReturnType<typeof createNappletDiagnostics>;

export function redactedSummary(entries: readonly DiagnosticEntry[], pin?: {eventId?: string; version: string}) {
  const ids = [pin?.eventId, pin?.version];
  const header = ids.every(id => typeof id === 'string' && /^[0-9a-f]{64}$/.test(id))
    ? 'Publication ' + ids[0] + '\nVersion ' + ids[1] + '\n' : '';
  return header + entries.map(row => '+' + row.elapsed + ' ms  ' + row.title + '\n' + row.detail).join('\n');
}
