import { parseResourceRequest, resourceFailure, ResourceError, type ResourceBytes } from './resource-contract.ts';
import type { ResourceAuthority, createResourceService } from './resource-service.ts';
import type { ResourceTransferPool } from './resource-transfers.ts';
import type { CapabilityOwner } from '../runtime/capability-broker.ts';

export type ResourceService = ReturnType<typeof createResourceService>;
export interface ResourceHost { service: ResourceService; transfers: ResourceTransferPool }
/** Captures the registered realm once. No public payload can select storage, identity or a recipient. */
export function createResourceBroker(host: ResourceHost, owner: CapabilityOwner) {
  const service = host.service.bind(owner.registration, owner.assertActive);
  const transfers = host.transfers.bind(owner.assertActive);
  return Object.freeze({
    revoke(): void { transfers.revoke(); service.revoke(); },
    async dispatch(value: unknown, authority: ResourceAuthority): Promise<string | null> {
      authority.assertActive();
      const type = value && typeof value === 'object' && 'type' in value ? value.type : null;
      const trace = owner.diagnostics;
      if (!owner.registration.domains.includes('resource')) {
        trace?.requestFailed(type, true);
        return null;
      }
      const complete = type === 'resource.bytes' || type === 'resource.bytesMany' ? trace?.resource() : undefined;
      try {
        if (type === 'resource.__chunk') {
          try {return JSON.stringify(await transfers.readAuthorized(value));}
          catch (error) {
            if (error instanceof ResourceError && error.code==='revoked' && value && typeof value==='object' && 'id' in value) {
              trace?.requestFailed('resource.bytes', false, 'revoked');
              return JSON.stringify({type:'resource.__chunk.result',id:value.id,error:'revoked'});
            }
            throw error;
          }
        }
        const request = parseResourceRequest(value);
        if (request.type === 'resource.cancel') transfers.cancel(request.id);
        const result = await service.execute(request, authority);
        authority.assertActive();
        if (result === null) { complete?.(false); return null; }
        if (request.type === 'resource.bytes') {
          const transfer = transfers.stage(request.id, result.value as ResourceBytes);
          complete?.(true);
          return JSON.stringify({ type: result.type, id: request.id, transfer });
        }
        if (request.type === 'resource.bytesMany') {
          const outcomes = result.items as ReadonlyArray<{ url: string; ok: boolean; value?: ResourceBytes; error?: string }>;
          const items = outcomes.map(item => item.ok ? { url: item.url, ok: true, transfer: transfers.stage(request.id, item.value!) } : item);
          if (complete) {
            const failed = outcomes.filter(item => !item.ok);
            complete(failed.length === 0, ...failed.map(item => item.error));
          }
          return JSON.stringify({ type: result.type, id: request.id, items });
        }
        return JSON.stringify(result);
      } catch (error) {
        const reason = error instanceof ResourceError ? error.code : 'network-error';
        if (complete) complete(false, reason);
        else if (type !== 'resource.cancel') trace?.requestFailed(type === 'resource.__chunk' ? 'resource.bytes' : type, true, reason);
        if (value && typeof value === 'object' && 'id' in value && typeof value.id === 'string') transfers.cancel(value.id);
        authority.assertActive();
        const failure = resourceFailure(value, reason);
        return failure === null ? null : JSON.stringify(failure);
      }
    },
  });
}
