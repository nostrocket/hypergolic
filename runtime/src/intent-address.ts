import {decode} from 'nostr-tools/nip19';
import {namedIntentId, parseIntentHandlerHint, routingRecord, routingText} from '../../src/routing/routing-contract';

export const INTENT_DECODE_ADDRESS = 'intent.__decodeAddress';

/** The binding can decode a fragment before invoking Intent. This does no discovery. */
export function createIntentAddressReceiver(allowed: boolean, live: () => boolean, send: (message: object) => void) {
  return (value: unknown): boolean => {
    if (value === null || typeof value !== 'object' || !('type' in value) || value.type !== INTENT_DECODE_ADDRESS) return false;
    if (!allowed || !live()) return true;
    let id: string;
    try { id = routingText('id' in value ? value.id : undefined, 128); } catch { return true; }
    const reply = {type: INTENT_DECODE_ADDRESS + '.result', id};
    try {
      const {fragment} = routingRecord(value, ['type','id','fragment']);
      const encoded = routingText(fragment, 2500);
      if (!/^naddr1[0-9a-z]+$/.test(encoded)) throw new Error('Invalid address');
      const result = decode(encoded);
      if (result.type !== 'naddr' || result.data.kind !== 35129 || !result.data.identifier) throw new Error('Invalid address');
      const {pubkey, identifier, relays} = result.data;
      const hint = parseIntentHandlerHint({address:namedIntentId(pubkey, identifier), ...(relays?.length ? {relays} : {})});
      send({...reply, hint});
    } catch { send({...reply, error:'Invalid intent address'}); }
    return true;
  };
}
