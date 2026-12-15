import {createRelayHealth} from '../network/relay-health.ts';
import {lookupAttempt} from './lookup-measurement.ts';
import {scheduledPublicationPort, type RelayReadQueue} from '../network/relay-read-queue.ts';
import { authenticateManifestEvent } from './verified-artifact.ts';
import { MAX_RELAYS_PER_ROLE, normalizeRelayUrl } from '../network/relay-settings.ts';
import type { NappletLookupCoordinate, PublishedArtifactSource, ReplaceableLookup } from './loader.ts';
import { MAX_PUBLISHED_QUERY_BYTES, MAX_MANIFESTS_PER_QUERY, DEFAULT_RELAY_TIMEOUT_MS } from './published-source.ts';
import { buildPublishedRelayRequest, buildUpdateRelayRequest } from './published-relay-request.ts';
import { parsePublishedRelayMessage } from './published-relay-wire.ts';

export interface NativePublishedRelayPort {
  newInstanceId(): string;
  queryPublishedRelay(operationId: string, url: string, requestText: string, subscriptionId: string): Promise<string[]>;
  queryPublishedRelayMeasured?(operationId: string, url: string, requestText: string, subscriptionId: string):
    Promise<{frames:string[]; connectedMs:number; firstEventMs?:number; eoseMs:number}>;
  cancelPublishedRelay(operationId: string): void;
  revokeAllPublishedRelay(): void;
}

function measuredPort(port: NativePublishedRelayPort, attempt: NonNullable<ReturnType<typeof lookupAttempt>>): NativePublishedRelayPort {
  return {
    newInstanceId: () => port.newInstanceId(),
    cancelPublishedRelay: id => port.cancelPublishedRelay(id),
    revokeAllPublishedRelay: () => port.revokeAllPublishedRelay(),
    async queryPublishedRelay(...args) {
      const offset = Math.round(performance.now() - attempt.start);
      const result = await port.queryPublishedRelayMeasured!(...args);
      for (const key of ['connectedMs','firstEventMs','eoseMs'] as const) {
        const value = result[key];
        if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) {
          attempt.metrics[key] = Math.min(attempt.metrics[key] ?? Infinity, offset + value);
        }
      }
      return result.frames;
    },
  };
}

export class NativePublishedRelayError extends Error {
  readonly code = 'PUBLISHED_RELAY_QUERY_FAILED';
  constructor() { super('The published napplet relay query failed'); this.name = 'NativePublishedRelayError'; }
}

export type NativePublishedRelayLookup = Readonly<{
  queryBatch?: PublishedArtifactSource['queryBatch'];
  query(coordinate: NappletLookupCoordinate, relays: readonly string[], pinnedEventId: string | null,
    signal: AbortSignal, discovery?: true): Promise<readonly unknown[]>;
}>;

const HEX64 = /^[0-9a-f]{64}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const MAX_NATIVE_RELAY_OPERATIONS = 4;
const MAX_NATIVE_TEXT_MESSAGES = 64;
const MAX_NATIVE_TEXT_BYTES = 2 * 1024 * 1024;
const fail = (): never => { throw new NativePublishedRelayError(); };

function selectedRelays(input: readonly string[], discovery?: true): string[] {
  const maximum = discovery ? MAX_RELAYS_PER_ROLE * 2 : MAX_RELAYS_PER_ROLE;
  if (!Array.isArray(input) || input.length < 1 || input.length > maximum) return fail();
  const relays = input.map(value => {
    try { return normalizeRelayUrl(value); } catch { return fail(); }
  });
  if (new Set(relays).size !== relays.length) return fail();
  return relays;
}

function candidateEvents(frames: unknown, subscriptionId: string): unknown[] {
  if (!Array.isArray(frames) || Object.getPrototypeOf(frames) !== Array.prototype || frames.length < 1 ||
      frames.length > MAX_NATIVE_TEXT_MESSAGES || Reflect.ownKeys(frames).length !== frames.length + 1) return fail();
  const events: unknown[] = [];
  let eventBytes = 0;
  let textBytes = 0;
  let eose = false;
  for (let index = 0; index < frames.length; index++) {
    const descriptor = Object.getOwnPropertyDescriptor(frames, String(index));
    if (!descriptor || !Object.hasOwn(descriptor, 'value') || eose || typeof descriptor.value !== 'string') return fail();
    textBytes += new TextEncoder().encode(descriptor.value).byteLength;
    if (textBytes > MAX_NATIVE_TEXT_BYTES) return fail();
    let message;
    try { message = parsePublishedRelayMessage(descriptor.value, subscriptionId); } catch { return fail(); }
    if (message.type === 'event') {
      eventBytes += new TextEncoder().encode(encodedCandidate(message.event)).byteLength;
      if (events.length >= MAX_MANIFESTS_PER_QUERY || eventBytes > MAX_PUBLISHED_QUERY_BYTES) return fail();
      events.push(message.event);
    }
    else if (message.type === 'eose') eose = true;
    else if (message.type === 'notice' || message.type === 'auth') continue;
    else return fail();
  }
  if (!eose) return fail();
  return events;
}

function encodedCandidate(event: unknown): string {
  try {
    const encoded = JSON.stringify(event);
    if (typeof encoded !== 'string') return fail();
    return encoded;
  } catch { return fail(); }
}

/** Release an unresponsive slot when the lookup still has peers waiting for their first turn. */
function queryPeer(port: NativePublishedRelayPort, outstanding: Map<string, () => void>, id: string,
  relay: string, request: ReturnType<typeof buildPublishedRelayRequest>, timeoutMs: number, shouldYield: () => boolean): Promise<string[]> {
  return new Promise<string[]>((resolve, reject) => {
    const cleanup = () => { clearTimeout(timer); return outstanding.delete(id); };
    const cancel = () => {
      if (!cleanup()) return;
      try { port.cancelPublishedRelay(id); } catch { /* The native deadline remains a backstop. */ }
      reject(new NativePublishedRelayError());
    };
    const timer = setTimeout(() => { if (shouldYield()) cancel(); }, timeoutMs);
    outstanding.set(id, cancel);
    try {
      port.queryPublishedRelay(id, relay, request.wire, request.subscriptionId).then(
        frames => { if (cleanup()) resolve(frames); }, error => { if (cleanup()) reject(error); });
    } catch (error) { cleanup(); reject(error); }
  });
}

function queryReplaceableRelays(relays: readonly string[], queryRelay: (relay: string, shouldYield: () => boolean) => Promise<boolean>,
  live: () => boolean, hasCandidates: () => boolean, retryPeers: boolean): Promise<boolean> {
  let next = 0, inFlight = 0;
  const waitingForFirstAttempt = () => next < relays.length;
  const failed = new Set<string>();
  const retries: string[] = [];
  return new Promise((resolve, reject) => {
    function pump(): void {
      if (!live()) { resolve(false); return; }
      while (live() && inFlight < MAX_NATIVE_RELAY_OPERATIONS) {
        const first = waitingForFirstAttempt();
        if (!first && hasCandidates()) break;
        const relay = first ? relays[next++] : retries.shift();
        if (relay === undefined) break;
        inFlight++;
        void queryRelay(relay, waitingForFirstAttempt).then(complete => {
          inFlight--;
          if (complete) failed.delete(relay);
          else {
            failed.add(relay);
            if (first && retryPeers) retries.push(relay);
          }
          pump();
        }, reject);
      }
      if (inFlight === 0) resolve(hasCandidates() || failed.size === 0);
    }
    pump();
  });
}

/**
 * Query selected, normalized destinations through the app-only native WSS port.
 * One deadline covers fan-out and retries. First attempts yield to untried
 * peers when necessary. After all selected peers start, an outstanding read
 * can use the remaining time without restarting DNS, TLS and REQ.
 * Abort, deadline expiry and shared budget violations cancel outstanding work. Individual relay
 * failures are isolated while another selected relay can still provide results.
 * Returned events are parsed envelopes only and remain unverified until the
 * artifact loader verifies signatures and content.
 */
export function createNativePublishedRelayLookup(
  port: NativePublishedRelayPort,
  timeoutMs = DEFAULT_RELAY_TIMEOUT_MS,
  admission?: {queue:RelayReadQueue; priority:'open'|'background'},
): NativePublishedRelayLookup {
  if (typeof port?.newInstanceId !== 'function' || typeof port.queryPublishedRelay !== 'function' ||
      typeof port.cancelPublishedRelay !== 'function' || typeof port.revokeAllPublishedRelay !== 'function' ||
      !Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > DEFAULT_RELAY_TIMEOUT_MS) return fail();

  const health = createRelayHealth();
  let epoch = admission?.queue.status().revision;
  return Object.freeze({
    query(coordinate: NappletLookupCoordinate, destinations: readonly string[], pinnedEventId: string | null,
      signal: AbortSignal, discovery?: true) {
      return read(coordinate,destinations,pinnedEventId,signal,discovery);
    },
    queryBatch(coordinates: readonly ReplaceableLookup[], destinations: readonly string[], signal: AbortSignal) {
      if (admission && admission.priority !== 'background') return Promise.reject(new NativePublishedRelayError());
      return read(coordinates[0]!, destinations, null, signal, undefined, coordinates);
    },
  });
  function read(coordinate: NappletLookupCoordinate, destinations: readonly string[], pinnedEventId: string | null,
      signal: AbortSignal, discovery?: true, batch?: readonly ReplaceableLookup[]): Promise<readonly unknown[]> {
      let relays: string[];
      let request: ReturnType<typeof buildPublishedRelayRequest>;
      try {
        relays = selectedRelays(destinations, discovery);
        if ((discovery && coordinate.kind === 5129) || (pinnedEventId !== null && (discovery || !HEX64.test(pinnedEventId)))) return Promise.reject(new NativePublishedRelayError());
        request = batch ? buildUpdateRelayRequest(batch) : buildPublishedRelayRequest(coordinate, pinnedEventId ?? undefined);
      } catch { return Promise.reject(new NativePublishedRelayError()); }
      if (signal.aborted) return Promise.reject(new NativePublishedRelayError());

      const attempt = lookupAttempt(signal);
      const revision = admission?.queue.status().revision;
      if (revision !== epoch) { health.reset(); epoch = revision; }
      if (admission) relays = health.order(relays);
      // Let a completed candidate at the native deadline settle before the outer cancellation.
      const budget = attempt ? Math.max(1, Math.min(timeoutMs, attempt.limit - 50)) : timeoutMs;
      return new Promise((resolve, reject) => {
        const outstanding = new Map<string, () => void>();
        const replaceable = discovery === true || !!batch || (coordinate.kind !== 5129 && pinnedEventId === null);
        const rounds = Math.ceil(relays.length / MAX_NATIVE_RELAY_OPERATIONS);
        const peerTimeout = Math.min(2_000, Math.floor((attempt ? budget : DEFAULT_RELAY_TIMEOUT_MS) / (rounds + 1)), timeoutMs);
        const attempted = new Set<string>();
        const current = admission?.queue.capture();
        const dispatchedAt = new Map<string,number>();
        const enqueuedAt = new Map<string,number>();
        function dispatched(relay: string) {
          attempted.add(relay);
          const now = performance.now();
          dispatchedAt.set(relay,now);
          if (attempt) {
            attempt.metrics.peers++;
            attempt.metrics.queueMs += Math.round(now - (enqueuedAt.get(relay) ?? now));
          }
        }
        const measured = attempt && port.queryPublishedRelayMeasured ? measuredPort(port, attempt) : port;
        const transport = admission
          ? scheduledPublicationPort(measured, admission.queue, admission.priority, dispatched)
          : measured;
        const usedIds = new Set<string>();
        const events: unknown[] = [];
        const candidatePayloads = new Set<string>();
        let invalidCandidate: unknown;
        const references = (batch ?? [coordinate]).map(value => value.kind === 5129 ? value : {...value, relayHints: []});
        let totalBytes = 0;
        let closed = false;
        let timer: ReturnType<typeof setTimeout>;
        const cancelOutstanding = (): void => {
          for (const cancel of outstanding.values()) cancel();
        };
        const cleanup = (): void => {
          clearTimeout(timer);
          signal.removeEventListener('abort', abort);
        };
        const finish = (success: boolean): void => {
          if (closed) return;
          closed = true;
          cleanup();
          cancelOutstanding();
          if (success && !signal.aborted && (!current || current()) && (!replaceable || attempted.size === relays.length)) {
            // Preserve the loader's distinction between empty and invalid replies.
            resolve(Object.freeze(events.length === 0 && invalidCandidate !== undefined ? [invalidCandidate] : events));
          }
          else reject(new NativePublishedRelayError());
        };
        const abort = (): void => finish(false);
        timer = setTimeout(() => finish(replaceable && attempted.size === relays.length && (events.length > 0 || invalidCandidate !== undefined)), budget);
        signal.addEventListener('abort', abort, { once: true });
        if (signal.aborted) { abort(); return; }

        const queryRelay = async (relay: string, shouldYield: () => boolean): Promise<boolean> => {
          let id: string;
          try { id = port.newInstanceId(); } catch { return false; }
          if (closed || typeof id !== 'string' || !UUID.test(id) || usedIds.has(id)) return false;
          usedIds.add(id);
          enqueuedAt.set(relay, performance.now());
          if (!admission) dispatched(relay);
          const note = (result: 'useful'|'empty'|'failed') => {
            const start = dispatchedAt.get(relay);
            if (admission && current?.() && start !== undefined && !signal.aborted)
              health.note(relay, performance.now() - start, result);
          };
          let frames: string[];
          try { frames = await queryPeer(transport, outstanding, id, relay, request, peerTimeout, shouldYield); }
          catch (error) {
            if (!closed && !signal.aborted && typeof error === 'object' && error !== null &&
                'code' in error && error.code === 'ERR_RELAY_TRANSPORT') {
              note('failed');
              if (attempt) attempt.transient = true;
            } else if (attempt && !signal.aborted) attempt.terminal = true;
            return false;
          }
          if (closed) return false;
          let relayEvents: unknown[];
          try { relayEvents = candidateEvents(frames, request.subscriptionId); }
          catch { if (attempt) attempt.terminal = true; return false; }
          if (attempt) attempt.metrics.firstResultMs ??= Math.round(performance.now() - attempt.start);
          let useful = false;
          for (const event of relayEvents) {
            const payload = encodedCandidate(event);
            if (candidatePayloads.has(payload)) { useful = true; continue; }
            const matches = references.some(reference => {
              try {
                const authenticated = authenticateManifestEvent(reference, event);
                return pinnedEventId === null || authenticated.id === pinnedEventId;
              } catch { return false; }
            });
            if (!matches) {
              if (attempt) attempt.terminal = true;
              invalidCandidate ??= event;
              continue;
            }
            const eventByteLength = new TextEncoder().encode(payload).byteLength;
            if (events.length >= MAX_MANIFESTS_PER_QUERY || totalBytes > MAX_PUBLISHED_QUERY_BYTES - eventByteLength) {
              finish(false); return false;
            }
            useful = true;
            candidatePayloads.add(payload);
            totalBytes += eventByteLength;
            events.push(event);
            if (pinnedEventId !== null || coordinate.kind === 5129) { note('useful'); finish(true); return true; }
          }
          note(useful ? 'useful' : 'empty');
          return true;
        };
        const querySelected = async (): Promise<boolean> => {
          let next = 0;
          let complete = true;
          const worker = async (): Promise<void> => {
            while (!closed && next < relays.length) {
              if (!await queryRelay(relays[next++]!, () => !attempt || next < relays.length)) complete = false;
            }
          };
          await Promise.all(Array.from({ length: Math.min(MAX_NATIVE_RELAY_OPERATIONS, relays.length) }, worker));
          return complete || events.length > 0 || invalidCandidate !== undefined;
        };
        const complete = replaceable
          ? queryReplaceableRelays(relays, queryRelay, () => !closed, () => events.length > 0, !attempt && (coordinate.kind === 35129 || !!batch || !!discovery))
            .then(foundOrComplete => foundOrComplete || invalidCandidate !== undefined)
          : querySelected();
        void complete.then(finish, () => finish(false));
      });
  }
}
