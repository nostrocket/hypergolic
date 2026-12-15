import type { FeedNotices } from '../network/feed-notices';
import {loadNativeRelayStreamPort,attachNativeRelayLifecycle} from '../network/native-relay-subscription-port';
import type {OutboxReadService} from './read-service';
import {createOutboxSubscriptions} from './subscriptions';
export function loadNativeOutboxSubscriptions(reads:OutboxReadService, notices?: FeedNotices) {
  const manager=createOutboxSubscriptions(loadNativeRelayStreamPort(),reads,notices),detach=attachNativeRelayLifecycle(manager);
  return Object.freeze({...manager,dispose(){detach();manager.revokeAll();}});
}
