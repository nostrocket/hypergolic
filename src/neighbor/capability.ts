import type {CapabilityOwner} from '../runtime/capability-broker.ts';
import type {NativeRegistration} from '../runtime/capability-protocol.ts';
import type {RequestHistory} from '../runtime/request-history.ts';

export function createNeighborCapability(registration:NativeRegistration, owner:CapabilityOwner, seen:RequestHistory) {
  let revoked = false;
  const registered = () => { if (revoked) throw Error('revoked'); owner.assertActive(); };
  let module: Promise<typeof import('./broker.ts')> | undefined;
  return {
    revoke() { revoked = true; void module?.then(service => service.revokeNeighbor(registration)).catch(() => {}); },
    async dispatch(row:Record<string,unknown>, type:string, active:()=>void) {
      const trace = owner.diagnostics;
      if (registration.fixture !== 'published' || !registration.domains.includes('neighbor') || typeof row.id !== 'string' || !row.id || row.id.length > 128) {
        trace?.requestFailed(type, true);
        return null;
      }
      if (['neighbor.create', 'neighbor.invite', 'neighbor.leave', 'neighbor.mute', 'neighbor.setOffer'].includes(type) && seen.claim(row.id, type)) {
        trace?.requestFailed(type, false, 'denied');
        return JSON.stringify({type:type+'.result',id:row.id,error:'denied'});
      }
      module ??= import('./broker.ts');
      const service = await module;
      active();
      const fields = await service.dispatchNeighbor(registration,row,active,registered,owner.title);
      if ('error' in fields) trace?.requestFailed(type, false, fields.error);
      return JSON.stringify({...fields,type:type + '.result',id:row.id});
    },
  };
}
