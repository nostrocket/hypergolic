import {nativeRelayReads} from './relay-read-queue';
import { requireNativeModule } from 'expo';
import type { NativePublishedRelayPort } from '../napplets/native-published-relay';
import {createCountService, type CountPort} from '../count/count-service';
import { createNativeRelayQuery } from './native-relay-query';

/** This process-owned port is never passed into WebView props or guest code. */
export function loadNativeRelayQuery(destinations: () => readonly string[]) {
  const port = requireNativeModule<NativePublishedRelayPort & CountPort>('HypergolicNappletHost');
  return {...createNativeRelayQuery(port, destinations, undefined, {queue:nativeRelayReads}), count:createCountService(port,destinations,nativeRelayReads)};
}
