import { requireNativeModule } from 'expo';
import { createNativeApprovalPort, type ApprovalModule } from './approval-port';

import type {NativeApprovalLeasePort} from '../security/approval-service';
import {getNeighborCatalog} from '../neighbor/catalog-native';
import {bindPublicationDestination} from '../neighbor/publication-routes';

export function loadNativeApprovalPort():NativeApprovalLeasePort {
  return Object.freeze<NativeApprovalLeasePort>({
    ...createNativeApprovalPort(requireNativeModule<ApprovalModule>('HypergolicNappletHost')),
    async bindNeighborDestination(registration,address,assertRegistered) {
      assertRegistered();
      const scope={...registration,assertActive:assertRegistered};
      const catalog=await getNeighborCatalog();
      await catalog.resolve(scope,address);
      await bindPublicationDestination(catalog,registration,scope,address);
      assertRegistered();
    },
  });
}
