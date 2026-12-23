import type {CvmService} from '../cvm/cvm-service';
import type {IdentityDataPort} from '../identity/identity-service.ts';
import type {NappletLinkBroker} from '../links/napplet-link-broker.ts';
import type {createBookmarkMutations} from '../lists/bookmark-mutation.ts';
import type {createCatalogRecommendations} from '../napplets/catalog-recommendation.ts';
import type {PublishedSessionDependencies} from '../napplets/published-session.ts';
import type {RelayQueryService} from '../network/native-relay-query';
import type {createRelaySubscriptions} from '../network/relay-subscriptions.ts';
import type {OutboxReadService} from '../outbox/read-service';
import type {createOutboxSubscriptions} from '../outbox/subscriptions.ts';
import type {ConfigBroker} from '../presentation/config-broker.ts';
import type {NotifyBroker} from '../presentation/notify-broker.ts';
import type {createDirectPublications} from '../relay/direct-publication.ts';
import type {createDirectReceiver} from '../relay/direct-receive.ts';
import type {ResourceHost} from '../resources/resource-broker.ts';
import type {RoutingBroker} from '../routing/routing-broker.ts';
import type {RoutingCatalog} from '../routing/routing-catalog.ts';
import type {ApprovalService} from '../security/approval-service.ts';
import type {UploadService} from '../uploads/upload-service.ts';

export type ApprovalPorts = Readonly<{
  service: ApprovalService;
  destinations(): readonly string[];
  canSign?(user: string): Promise<boolean>;
  direct?: ReturnType<typeof createDirectPublications>;
  directReceiver?: ReturnType<typeof createDirectReceiver>;
  bookmarks?: ReturnType<typeof createBookmarkMutations>;
  closeReview?(sessionId: string): void;
}>;

/** Shell services that read for a napplet. A missing service refuses its requests. */
interface ReadServices {
  readonly queries?: RelayQueryService | undefined;
  readonly resources?: ResourceHost | undefined;
  readonly identityData?: IdentityDataPort | undefined;
  readonly outbox?: OutboxReadService | undefined;
}

/** Everything one napplet view's broker may use, beyond storage and its native port. */
export interface BrokerServices extends ReadServices {
  readonly closeRelay?: ((request: unknown) => void) | undefined;
  readonly closeOutbox?: ((request: unknown) => void) | undefined;
  readonly recommendations?: ReturnType<typeof createCatalogRecommendations> | undefined;
  readonly bookmarks?: ReturnType<typeof createBookmarkMutations> | undefined;
}

/** Everything a napplet view's receiver may use. Add a new service here, never as another parameter. */
export interface ReceiverServices extends ReadServices {
  readonly approvals?: ApprovalPorts | undefined;
  readonly subscriptions?: ReturnType<typeof createRelaySubscriptions> | undefined;
  readonly uploads?: UploadService | undefined;
  readonly routing?: Readonly<{broker: RoutingBroker; catalog: RoutingCatalog}> | undefined;
  readonly notify?: NotifyBroker | undefined;
  readonly config?: ConfigBroker | undefined;
  readonly outboxStreams?: ReturnType<typeof createOutboxSubscriptions> | undefined;
  readonly nappletLinks?: NappletLinkBroker | undefined;
  readonly cvm?: CvmService | undefined;
}

export interface RuntimeServices extends ReceiverServices {
  readonly published?: Omit<PublishedSessionDependencies, 'identity' | 'database' | 'newInstanceId'> | undefined;
}
