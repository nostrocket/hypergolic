import {requireNativeModule} from 'expo';
import {randomUUID} from 'expo-crypto';
import type {RelayOutcome} from '../network/relay-service';
import type {RedeliverySender} from './durable-delivery';

interface DeliveryModule {
  beginOutboxRedelivery(token: string, user: string, epoch: number, wire: string, relays: string): boolean;
  publishOutboxRedelivery(token: string, relay: string): Promise<string>;
  cancelOutboxRedelivery(token: string): void;
}

export function loadNativeRedelivery(): RedeliverySender | null {
  const native = requireNativeModule<DeliveryModule>('HypergolicNappletHost');
  if (typeof native.beginOutboxRedelivery !== 'function' || typeof native.publishOutboxRedelivery !== 'function' ||
      typeof native.cancelOutboxRedelivery !== 'function') return null;
  return async (record, relays, account, execution) => {
    const token = randomUUID(), rows: RelayOutcome[] = [];
    const cancel = () => { try { native.cancelOutboxRedelivery(token); } catch { /* Native jobs expire and honor lifecycle revocation. */ } };
    execution.assertActive();
    if (!native.beginOutboxRedelivery(token, account.user, account.epoch, JSON.stringify(record.event), JSON.stringify(relays))) {
      throw Error('native delivery unavailable');
    }
    execution.signal.addEventListener('abort', cancel, {once:true});
    try {
      async function worker(index: number): Promise<void> {
        if (index >= relays.length) return;
        execution.assertActive();
        const relay = relays[index]!;
        try { rows[index] = JSON.parse(await native.publishOutboxRedelivery(token, relay)) as RelayOutcome; }
        catch {
          execution.assertActive();
          rows[index] = {relay,eventId:record.event.id,status:'unknown',reason:'publication result unavailable'};
        }
        execution.assertActive();
        await worker(index + 4);
      }
      await Promise.all([worker(0),worker(1),worker(2),worker(3)]);
      return rows;
    } finally {execution.signal.removeEventListener('abort',cancel);cancel();}
  };
}
