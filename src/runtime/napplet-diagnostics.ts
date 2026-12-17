import type {RelaySubscribeRequest, RelaySubscriptionMessage} from '../network/relay-subscription-contract.ts';

import {NAP_CATALOGUE} from './nap-catalogue.ts';
import {IDENTITY_OPERATIONS, STORAGE_OPERATIONS, SUPPORTED_CAPABILITY_DOMAINS} from './capability-protocol.ts';
import {COMMON_OPERATIONS} from '../common/common-contract.ts';
import {FILE_OPERATIONS} from '../files/documents.ts';
import {neighborOperations} from '../neighbor/wire.ts';
import {RESOURCE_ERRORS} from '../resources/resource-contract.ts';

const publicOperations = new Set<string>([
  ...IDENTITY_OPERATIONS, ...STORAGE_OPERATIONS, ...COMMON_OPERATIONS, ...FILE_OPERATIONS.map(op => 'fs.' + op),
  ...neighborOperations, 'resource.info', 'resource.bytes', 'resource.bytesMany',
  'catalog.get', 'count.query', 'relay.query', 'outbox.query', 'outbox.getEvent', 'outbox.resolveRelays',
  'system.naps', 'system.services', 'system.relays', 'system.eventCache', 'system.media',
  'system.nappletStorage', 'system.scopes', 'system.scope',
]);

const hostFailureCodes = new Set([
  'invalid-session', 'bridge-unavailable', 'fixture-integrity', 'artifact-integrity',
  'gamepad-isolation', 'runtime-bootstrap', 'runtime-timeout', 'frame-navigation', 'webview-update-required',
]);
// Only host-defined reasons for the operation's own domain may enter a recording or export.
const failureReasons: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ['resource', new Set([...RESOURCE_ERRORS, 'revoked'])],
  ['fs', new Set(['unsupported', 'io-error', 'invalid-data', 'invalid-path', 'permission-denied', 'cancelled',
    'too-large', 'not-found', 'not-a-file', 'not-a-directory', 'conflict', 'quota-exceeded'])],
  ['catalog', new Set(['catalog unavailable'])],
  ['neighbor', new Set(['unsupported', 'denied', 'cancelled', 'not found', 'invalid', 'revoked'])],
]);
function safeReasons(domain: string, reasons: readonly unknown[]) {
  const allowed = failureReasons.get(domain);
  return [...new Set(reasons.filter((reason): reason is string => typeof reason === 'string' && allowed?.has(reason) === true))];
}
const publicDomains = new Set([...NAP_CATALOGUE.map(row => row.domain), ...SUPPORTED_CAPABILITY_DOMAINS]);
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

function recordLink(entry: DiagnosticEntry, now: () => number) {
  let last = now();
  let phase = 'Admission';
  const times: string[] = [];
  function record() {
    const end = now();
    times.push(phase + ' ' + Math.max(0, end - last) + ' ms');
    last = end;
  }
  return {
    stage(next: 'Resolution' | 'Review' | 'Preparation' | 'Startup') {
      record();
      phase = next;
      entry.detail = [...times, phase + ' pending'].join(' · ');
    },
    finish(outcome: 'opened' | 'failed' | 'rejected' | 'mount-timeout') {
      record();
      entry.title = outcome === 'opened' ? 'Napplet opened' :
        outcome === 'rejected' ? 'Opening declined' : 'Napplet did not open';
      entry.detail = times.join(' · ');
    },
  };
}

type StartupPhase = 'Verification and staging' | 'Review' | 'Host startup';
function recordPinnedStartup(entry: DiagnosticEntry, now: () => number) {
  let phase: StartupPhase = 'Verification and staging';
  let last = now(), finished = false;
  const times: Record<StartupPhase, number> = {'Verification and staging':0, Review:0, 'Host startup':0};
  function record() {
    const current = now();
    times[phase] += Math.max(0, current - last);
    last = current;
  }
  return {
    stage(next: StartupPhase) {
      if (finished) return;
      record();
      phase = next;
      entry.detail = phase + ' pending';
    },
    finish(result:'ready'|'failed'|'closed') {
      if (finished) return;
      finished = true;
      record();
      entry.title = result === 'ready' ? 'Saved napplet host ready' : result === 'failed' ? 'Saved napplet open failed' : 'Saved napplet open cancelled';
      entry.detail = Object.entries(times).map(([name,elapsed]) => name + ' ' + elapsed + ' ms').join(' · ');
    },
  };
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
    hostError(code?: string, exit?: 'crashed' | 'terminated') {
      if (exit) {
        add('Renderer stopped', exit === 'crashed' ? 'Android reported a renderer crash.' : 'The web content process ended.');
        return;
      }
      const detail = code && hostFailureCodes.has(code) ? code : 'The native host stopped this document.';
      add('Host failed', detail);
    },
    openFailed: () => add('Open failed', 'The shell could not prepare the pinned document.'),
    requestFailed(type: unknown, unavailable = false, reason?: unknown) {
      const domain = typeof type === 'string' && type.length <= 128 ? type.split('.', 1)[0] : undefined;
      const label = typeof type === 'string' && publicOperations.has(type) ? type :
        domain && publicDomains.has(domain) ? domain : 'Unknown domain';
      const detail = [label, ...safeReasons(domain ?? '', [reason])].join(' · ');
      add(unavailable ? 'Unsupported or invalid operation' : 'Capability request failed', detail);
    },
    neighborBusy: () => add('Neighborhood request queue busy',
      'A read could not start before the queue filled or the wait expired. Access was not revoked.'),
    ready: () => add('Host ready', 'The native host reported the document ready.'),
    // No address, title, peer or identity is passed to the timing recorder.
    link: () => recordLink(add('Opening napplet', 'Checking availability.'), now),
    pinnedStartup: () => recordPinnedStartup(add('Opening saved napplet', 'Verification and staging pending'), now),
    relayQuery() {
      const entry = add('Relay query pending', 'Waiting for the shell.');
      return (ok: boolean) => {
        entry.title = ok ? 'Relay query completed' : 'Relay query failed';
        entry.detail = 'Elapsed ' + Math.max(0, now() - start - entry.elapsed) + ' ms.';
      };
    },
    resource() {
      const entry = add('Resource request pending', 'Waiting for the resource broker.');
      return (ok: boolean, ...reasons: unknown[]) => {
        entry.title = ok ? 'Resource request completed' : 'Resource request failed';
        const elapsed = 'Elapsed ' + Math.max(0, now() - start - entry.elapsed) + ' ms.';
        entry.detail = [elapsed, ...safeReasons('resource', reasons)].join('\n');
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
