import type {EffectAuthority} from '../security/approval-service.ts';
import {captureRelayOutcomes} from '../security/relay-outcomes.ts';
import type {VerifiedSignedEvent} from '../security/signed-event.ts';
import {DELIVERY_LIFETIME_MS, DELIVERY_MAX_ATTEMPTS, DELIVERY_PROFILE, deliveryKey, deliveryScope, deliveryStatus, requestFingerprint,
  type DeliveryOwner, type DeliveryRecord, type DeliveryScope} from './delivery-contract.ts';
import type {DeliveryStore} from './delivery-store.ts';
import type {OutboxPublicationPlan} from './publication-plan.ts';
import type {OutboxPublishRequest} from './publication-contract.ts';
import type {RelayOutcome} from '../network/relay-service.ts';

type Account = Readonly<{user: string; epoch: number; vaultId: string; vaultRevision: number}>;
type Current = Account & Readonly<{assertActive(): void}>;
type Grant = Readonly<{grantRevision: number}>;
export interface DeliveryAuthority {
  current(): Current | null;
  grant(owner: DeliveryOwner, account: Current, active: () => void): Promise<Grant | null>;
}
export type RedeliverySender = (record: DeliveryRecord, relays: readonly string[], account: Current, execution: EffectAuthority) => Promise<readonly RelayOutcome[]>;
export class DurableDeliveryError extends Error {}
const backoff = [30_000, 60_000, 120_000, 300_000, 600_000, 1_800_000] as const;
const key = (scope: DeliveryScope) => JSON.stringify(deliveryKey(scope));
const appKey = (scope: Pick<DeliveryOwner, 'user' | 'publisher' | 'appId'>) => JSON.stringify([scope.user,scope.publisher,scope.appId]);

function unconfirmed(row: DeliveryRecord): readonly string[] {
  if (row.cancelled || row.required.some(relay => row.outcomes[relay] === 'rejected')) return [];
  return row.destinations.filter(relay => row.outcomes[relay] !== 'accepted' && row.outcomes[relay] !== 'rejected');
}
function assess(record: DeliveryRecord, relays: readonly string[], results: unknown, time: number): DeliveryRecord {
  const outcomes = captureRelayOutcomes(results, relays, record.event.id);
  const next: DeliveryRecord = {...record, revision:record.revision + 1, outcomes:{...record.outcomes}};
  const merged = {...next.outcomes};
  for (const outcome of outcomes) merged[outcome.relay] = outcome.status;
  const assessed = {...next, outcomes:merged};
  return {...assessed, next: unconfirmed(assessed).length && assessed.attempt < DELIVERY_MAX_ATTEMPTS &&
    time < assessed.created + DELIVERY_LIFETIME_MS ? time + backoff[Math.max(0, assessed.attempt - 1)]! : null};
}

export function createDurableDelivery(store: DeliveryStore, authority: DeliveryAuthority, send: RedeliverySender, now = Date.now) {
  let foreground = false;
  let closed = false;
  let running = false;
  let wake: ReturnType<typeof setTimeout> | undefined;
  let job: {scope: DeliveryScope; controller: AbortController} | undefined;
  const reserved = new Map<string,{scope:DeliveryScope; cancel(): void}>();
  const changing = new Map<string,number>();
  const stopping = new Set<string>();
  const assertOpen = () => {if (closed) throw new DurableDeliveryError('delivery unavailable');};
  const schedule = (delay = 0) => {
    if (closed || !foreground) return;
    clearTimeout(wake);
    wake = setTimeout(() => {void retry();}, Math.max(0, delay));
  };
  const activeAccount = (expected: Current, signal: AbortSignal) => {
    assertOpen(); expected.assertActive();
    if (signal.aborted || !foreground) throw new DurableDeliveryError('delivery paused');
  };
  function eligible(record: DeliveryRecord, account: Current, grant: Grant | null) {
    return grant !== null && grant.grantRevision === record.grantRevision && record.vaultId === account.vaultId &&
      record.vaultRevision === account.vaultRevision;
  }
  async function retryRow(record: DeliveryRecord, account: Current, active: () => void, signal: AbortSignal) {
    const grant = await authority.grant(record.owner, account, active);
    active();
    if (!eligible(record,account,grant)) {
      await store.save({...record,cancelled:true,next:null,revision:record.revision + 1}, record.revision, active);
      return;
    }
    const time = now(), relays = unconfirmed(record);
    if (!relays.length || record.attempt >= DELIVERY_MAX_ATTEMPTS || record.created + DELIVERY_LIFETIME_MS <= time) {
      await store.save({...record,next:null,revision:record.revision+1},record.revision,active);
      return;
    }
    const started = await store.save({...record,attempt:record.attempt+1,revision:record.revision+1,
      next:time + backoff[record.attempt]!},record.revision,active);
    active();
    const receipts = await send(started, relays, account, {assertActive:active,signal});
    active();
    await store.save(assess(started,relays,receipts,now()),started.revision,active);
  }
  async function retry() {
    if (running || !foreground || closed) return;
    let due = 30_000;
    const account = (() => {try {return authority.current();} catch {return null;}})();
    if (!account) {schedule(due);return;}
    running = true;
    const controller = new AbortController();
    const active = () => activeAccount(account,controller.signal);
    try {
      const rows = await store.forAccount(account.user, active);
      active();
      const pending = rows.filter(row => row.next !== null && !reserved.has(key(row.owner)) && !stopping.has(key(row.owner)) && !changing.has(appKey(row.owner)))
        .sort((a,b) => a.next! - b.next!);
      const record = pending[0];
      if (record && record.next! <= now()) {
        due = 0;
        job = {scope:record.owner,controller};
        await retryRow(record,account,() => {
          active();
          if (stopping.has(key(record.owner)) || changing.has(appKey(record.owner))) throw new DurableDeliveryError('delivery cancelled');
        },controller.signal);
      } else if (record) due = Math.min(due, record.next! - now());
    } catch {due = 30_000;}
    finally {job=undefined;running=false;schedule(due);}
  }
  return Object.freeze({
    setForeground(value: boolean) {
      foreground = value;
      if (!value) { clearTimeout(wake); job?.controller.abort(); }
      else schedule();
    },
    accountChanged() {job?.controller.abort();schedule();},
    async grantChanging(owner: Pick<DeliveryOwner,'user'|'publisher'|'appId'>, applying: boolean) {
      const selected = appKey(owner), count = changing.get(selected) ?? 0;
      if (!applying) {
        if (count <= 1) changing.delete(selected); else changing.set(selected,count-1);
        schedule();
        return;
      }
      changing.set(selected,count+1);
      for (const entry of [...reserved.values()]) if (appKey(entry.scope) === selected) entry.cancel();
      if (job && appKey(job.scope) === selected) job.controller.abort();
      const rows = await store.forAccount(owner.user,assertOpen);
      for (const row of rows) {
        if (appKey(row.owner) !== selected || row.next === null) continue;
        await store.save({...row,cancelled:true,next:null,revision:row.revision+1},row.revision,assertOpen);
      }
    },
    async reserve(request: OutboxPublishRequest, origin: DeliveryOwner, active: () => void, cancel: () => void) {
      const id = request.options.deliveryId;
      if (!id) throw new DurableDeliveryError('delivery id required');
      const scope = deliveryScope({...origin,deliveryId:id}), scopeKey = key(scope);
      if (reserved.has(scopeKey) || stopping.has(scopeKey) || changing.has(appKey(scope))) throw new DurableDeliveryError('delivery already pending');
      const entry = {scope,cancel};
      reserved.set(scopeKey,entry);
      const release = () => {if (reserved.get(scopeKey) === entry) reserved.delete(scopeKey);schedule();};
      try {
        assertOpen(); active();
        const fingerprint = requestFingerprint(request,scope);
        const existing = await store.read(scope,active);
        if (existing) throw new DurableDeliveryError(existing.requestHash === fingerprint ? 'delivery already recorded' : 'delivery id conflict');
        const account = authority.current();
        if (!account || account.user !== scope.user) throw new DurableDeliveryError('delivery unavailable');
        const grant = await authority.grant(scope,account,active);
        if (!grant) throw new DurableDeliveryError('durable delivery unavailable for this grant');
        const check = () => {assertOpen();account.assertActive();active();};
        check();
        return Object.freeze({
          release,
          async persist(plan: OutboxPublicationPlan, event: VerifiedSignedEvent, execution: EffectAuthority) {
            // Recheck the durable grant at the final pre-dispatch decision.
            const checked = () => {
              assertOpen();account.assertActive();execution.assertActive();
              if (reserved.get(scopeKey) !== entry || stopping.has(scopeKey) || changing.has(appKey(scope))) {
                throw new DurableDeliveryError('delivery cancelled');
              }
            };
            checked();
            const latest = await authority.grant(scope,account,checked);
            if (latest?.grantRevision !== grant.grantRevision) throw new DurableDeliveryError('delivery grant changed');
            const created = now();
            return store.save({owner:scope,requestHash:fingerprint,grantRevision:grant.grantRevision,
              vaultId:account.vaultId,vaultRevision:account.vaultRevision,created,next:created + backoff[0],
              attempt:1,revision:0,cancelled:false,event,destinations:plan.event.destinations,required:plan.requiredInboxes,outcomes:{}},null,checked);
          },
        });
      } catch (error) {release();throw error;}
    },
    async recordInitial(record: DeliveryRecord, results: unknown) {
      try {await store.save(assess(record,record.destinations,results,now()),record.revision,assertOpen);}
      catch { /* The original persisted event remains eligible for recovery. */ }
      schedule();
    },
    async control(owner: DeliveryOwner, deliveryId: string, cancel: boolean, active: () => void) {
      const scope = deliveryScope({...owner,deliveryId}), ownerKey = key(scope);
      if (!cancel) {
        const record = await store.read(scope,active);
        return record ? deliveryStatus(record) : null;
      }
      if (stopping.has(ownerKey) || changing.has(appKey(scope))) throw new DurableDeliveryError('delivery busy');
      stopping.add(ownerKey);
      try {
        const pending = reserved.get(ownerKey);
        pending?.cancel();
        if (job && key(job.scope) === ownerKey) job.controller.abort();
        const record = await store.read(scope,active);
        if (!record) return pending ? {profile:DELIVERY_PROFILE,deliveryId,eventId:undefined,state:'cancelled' as const,relays:{}} : null;
        const ended = record.next === null ? record
          : await store.save({...record,cancelled:true,next:null,revision:record.revision+1},record.revision,active);
        return deliveryStatus(ended);
      } finally {stopping.delete(ownerKey);schedule();}
    },
    async close() {
      closed=true;clearTimeout(wake);job?.controller.abort();await store.close();
    },
  });
}
export type DurableDelivery = ReturnType<typeof createDurableDelivery>;
export type DeliveryReservation = Awaited<ReturnType<DurableDelivery['reserve']>>;
