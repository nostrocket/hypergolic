import { requireNativeModule, requireOptionalNativeModule } from 'expo';
import { createNativeApprovalPort, type ApprovalModule } from './approval-port';

import type {NativeApprovalLeasePort} from '../security/approval-service';
import {getNeighborCatalog} from '../neighbor/catalog-native';
import {bindPublicationDestination} from '../neighbor/publication-routes';

export function loadNativeApprovalPort(localSigner?: (user:string)=>Promise<boolean>):NativeApprovalLeasePort {
  const signer = requireOptionalNativeModule<{listConversationTrustAsync?:unknown}>('HypergolicSignerCore');
  return Object.freeze<NativeApprovalLeasePort>({
    ...createNativeApprovalPort(requireNativeModule<ApprovalModule>('HypergolicNappletHost')),
    async bindNeighborDestination(registration,address,assertRegistered) {
      assertRegistered();
      const scope={...registration,assertActive:assertRegistered};
      const catalog=await getNeighborCatalog();
      const route = await catalog.resolve(scope,address);
      await bindPublicationDestination(catalog,registration,scope,address);
      if (route.conversationName && signer?.listConversationTrustAsync && await localSigner?.(registration.user).catch(()=>false)) {
        assertRegistered();
        return route.conversationName;
      }
      assertRegistered();
    },
  });
}
