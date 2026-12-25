import {isNeighborhoodAddress} from '../neighbor/address.ts';
import type {OutboxPublicationPlan} from '../outbox/publication-plan.ts';
import type {NativeApprovalLease, NativeApprovalLeasePort} from './approval-contract.ts';

/** Display only. Neither a status nor a cached decision can authorize a signature. */
export type NearbySigningStatus = Readonly<{
  sessionId: string; generation: string; linkSession: string; topic: string; count: number;
}>;
export type SigningDisposition = 'once' | 'session' | 'revoked';

function validId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 512;
}

export function parseSigningStatus(raw: string | null): NearbySigningStatus | null {
  if (raw === null) return null;
  if (typeof raw !== 'string' || raw.length > 4096) throw new Error('Invalid signing status');
  const parsed: unknown = JSON.parse(raw);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Invalid signing status');
  const {sessionId, generation, linkSession, topic, count} = parsed as Partial<NearbySigningStatus>;
  if (!validId(sessionId) || !validId(generation) || !validId(linkSession) ||
      typeof topic !== 'string' || !/^[A-Za-z0-9._-]{1,64}$/.test(topic) ||
      typeof count !== 'number' || !Number.isInteger(count) || count < 0 || count > 120) throw new Error('Invalid signing status');
  return Object.freeze({sessionId, generation, linkSession, topic, count});
}

export function stopSigning(native: NativeApprovalLeasePort) {
  try { native.stopNearbySigning?.(); } catch { /* Native lifecycle revocation runs independently. */ }
}

export function focusedSigning(native: NativeApprovalLeasePort, focus: string | null) {
  if (!focus) return null;
  try {
    const status = native.nearbySigningStatus?.();
    if (!status || status.sessionId === focus) return status ?? null;
  } catch { /* Never keep an undisplayable permit. */ }
  stopSigning(native);
  return null;
}

/** Read the lease again across asynchronous boundaries, including before returning a receipt. */
export function signingForSend(native: NativeApprovalLeasePort, lease: NativeApprovalLease, plan: OutboxPublicationPlan) {
  const [route] = plan.destinations;
  if (!native.nearbySigningDisposition || !isNeighborhoodAddress(route?.relay)) return () => false;
  const initial = native.nearbySigningDisposition(lease);
  if (initial !== 'session' && initial !== 'once') throw new Error('APPROVAL_DENIED');
  if (initial === 'session' && (plan.destinations.length !== 1 || plan.ownSource !== 'skipped' ||
      plan.requiredInboxes.length || route?.sources.length !== 1 || route.sources[0]?.kind !== 'explicit')) {
    throw new Error('APPROVAL_DENIED');
  }
  return () => {
    if (native.nearbySigningDisposition?.(lease) !== initial) throw new Error('APPROVAL_DENIED');
    return initial === 'session';
  };
}
