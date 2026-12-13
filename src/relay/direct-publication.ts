import type {OutboxReadService} from '../outbox/read-service.ts';
import type {NativeRegistration} from '../runtime/capability-protocol.ts';
import {captureEventSnapshot, type EventSnapshot} from '../security/event-snapshot.ts';
import {captureDirectPublish, directScheme} from './direct-contract.ts';

type DirectRequest = ReturnType<typeof captureDirectPublish>;
export type DirectReview = Readonly<{recipient: string; encryption: DirectRequest['encryption']; plaintext: string; event: EventSnapshot}>;
type Prepared = {owner: NativeRegistration; id: string; review: DirectReview; expires: number; timer: ReturnType<typeof setTimeout>};
type Encrypt = {
  supported(user: string): Promise<boolean>;
  encrypt(user: string, recipient: string, content: string, scheme: DirectRequest['encryption'], active: () => void): Promise<string>;
};

export function createDirectPublications(crypto: Encrypt, outbox: OutboxReadService, now = Date.now) {
  const prepared = new Map<string, Prepared>(), working = new Set<string>();
  function clear(generation: string) {
    const row = prepared.get(generation);
    if (row) clearTimeout(row.timer);
    prepared.delete(generation);
  }

  return Object.freeze({
    async prepare(owner: NativeRegistration, request: DirectRequest, signal: AbortSignal, assertActive: () => void) {
      const {user, generation} = owner;
      const active = () => { if (signal.aborted) throw Error('request cancelled'); assertActive(); };
      active();
      if (owner.fixture !== 'published' || !owner.domains.includes('relay') || !outbox.resolveRelays ||
          working.has(generation) || prepared.has(generation) || working.size + prepared.size >= 6) throw Error('encrypted publication unavailable');
      working.add(generation);
      try {
        if (!await crypto.supported(user)) throw Error('selected signer cannot encrypt');
        active();
        const plan = await outbox.resolveRelays({type:'outbox.resolveRelays', id:request.id,
          target:{authors:[request.recipient], direction:'write'}}, user, signal, active);
        active();
        if (plan.source === 'fallback' || plan.incomplete || plan.missingAuthors.length > 0) throw Error('recipient relays unavailable');
        const plaintext = request.event.content;
        const ciphertext = await crypto.encrypt(user, request.recipient, plaintext, request.encryption, active);
        active();
        if (directScheme(ciphertext) !== request.encryption) throw Error('encrypted publication unavailable');
        const event = captureEventSnapshot({...request.event, content: ciphertext}, user, plan.relays);
        const review = Object.freeze({recipient:request.recipient, encryption:request.encryption, plaintext, event});
        const row = {owner, id:request.id, review, expires:now()+10_000, timer:setTimeout(() => clear(generation),10_000)};
        prepared.set(generation, row);
        return event.event;
      } finally { working.delete(generation); }
    },
    bind(owner: NativeRegistration, id: string, event: unknown): DirectReview | null {
      const row = prepared.get(owner.generation);
      if (!row || row.id !== id || row.expires <= now() ||
          JSON.stringify(row.owner) !== JSON.stringify(owner)) return null;
      clear(owner.generation);
      const captured = captureEventSnapshot(event, owner.user, row.review.event.destinations);
      return captured.hash === row.review.event.hash ? row.review : null;
    },
    revoke: clear,
  });
}
