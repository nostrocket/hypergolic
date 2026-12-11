import type {DurableDelivery} from '../outbox/durable-delivery.ts';
import type {createBookmarkMutations} from '../lists/bookmark-mutation.ts';
import {type ReadCatalog} from '../routing/catalog-read.ts';
import {type NappletDiagnostics} from './napplet-diagnostics.ts';
import {createCatalogRecommendations} from '../napplets/catalog-recommendation.ts';
import {createLegacyImageBroker} from './legacy-image-broker.ts';
import {createLegacySubscriptionBroker} from './legacy-subscription-broker.ts';
import type {CvmService} from '../cvm/cvm-service';
import {createOutboxSubscriptionBroker} from '../outbox/subscription-broker.ts';
import type {createOutboxSubscriptions} from '../outbox/subscriptions.ts';
import type {OutboxReadService} from '../outbox/read-service';
import type {ConfigBroker} from '../presentation/config-broker.ts';
import type {NotifyBroker} from '../presentation/notify-broker.ts';
import type {RoutingBroker} from '../routing/routing-broker.ts';
import type {IdentityDataPort} from '../identity/identity-service.ts';
import type {UploadService} from '../uploads/upload-service.ts';
import type {ResourceHost} from '../resources/resource-broker.ts';
import type {createDirectReceiver} from '../relay/direct-receive.ts';
import type {createDirectPublications} from '../relay/direct-publication.ts';
import {createRelaySubscriptionBroker} from './relay-subscription-broker.ts';
import {createRelaySubscriptions} from '../network/relay-subscriptions.ts';
import type {RelayQueryService} from '../network/native-relay-query';
import type {ShellDatabase} from '../storage/database.ts';
import {ShellStorageError} from '../storage/ports.ts';
import {type NappletDescriptor} from '../shell/workspace.ts';
import {createCapabilityBroker} from './capability-broker.ts';
import type {ApprovalService} from '../security/approval-service.ts';
import {identifier} from '../storage/codec.ts';
import type {NappletLinkBroker} from '../links/napplet-link-broker.ts';
import type {NativeRegistration} from './capability-protocol.ts';
import type {NativeCapabilityEvent, RuntimeNativePort} from './runtime-owner.ts';

export type ApprovalPorts = Readonly<{
  service: ApprovalService;
  destinations(): readonly string[];
  canSign?(user: string): Promise<boolean>;
  direct?: ReturnType<typeof createDirectPublications>;
  directReceiver?: ReturnType<typeof createDirectReceiver>;
  bookmarks?: ReturnType<typeof createBookmarkMutations>;
  delivery?: DurableDelivery;
  closeReview?(sessionId: string): void;
}>;

export function capabilityReceiver(database: ShellDatabase, native: RuntimeNativePort,
  approvals: ApprovalPorts | undefined,
  session: NappletDescriptor, configuration: Omit<NativeRegistration, 'generation'>, assertActive: () => void, queries?: RelayQueryService, subscriptions?: ReturnType<typeof createRelaySubscriptions>, resources?: ResourceHost, uploads?: UploadService, identityData?: IdentityDataPort, routing?: RoutingBroker, notify?: NotifyBroker, config?: ConfigBroker, outbox?: OutboxReadService, outboxStreams?:ReturnType<typeof createOutboxSubscriptions>,
  nappletLinks?: Readonly<{ broker: NappletLinkBroker; source: NappletDescriptor }>, cvm?:CvmService, readDiagnostics?: () => NappletDiagnostics | undefined, readCatalog?: ReadCatalog) {
  let generation: string | null = null;
  let broker: ReturnType<typeof createCapabilityBroker> | null = null;
  const canSign = approvals?.canSign;
  const recommendations = configuration.domains.includes('lists') && configuration.domains.includes('relay') && queries && canSign
    ? createCatalogRecommendations(configuration.user, queries, () => canSign(configuration.user)) : undefined;
  let streams:ReturnType<typeof createRelaySubscriptionBroker>|null=null;
  let legacyStreams:ReturnType<typeof createLegacySubscriptionBroker>|null=null;
  let legacyImages:ReturnType<typeof createLegacyImageBroker>|null=null;
  let outboxSubscriptions:ReturnType<typeof createOutboxSubscriptionBroker>|null=null;
  return Object.freeze({
    revoke: () => { broker?.revoke(); streams?.revoke(); legacyStreams?.revoke(); legacyImages?.revoke(); outboxSubscriptions?.revoke(); if (generation) {approvals?.bookmarks?.revoke(generation); approvals?.direct?.revoke(generation); routing?.close(generation); notify?.close(generation); config?.close(generation);} },
    assertGeneration: (candidate: string) => { if (generation === null || generation !== candidate) throw new ShellStorageError('REVOKED'); },
    receive(event: NativeCapabilityEvent): void {
      try {
        assertActive();
        if (event.type !== 'capability' || event.sessionId !== session.id) return;
        identifier(event.token); identifier(event.generation);
        if (generation === null) {
          generation = event.generation;
          const owner={title:session.title,readCatalog,relayStatus:() => streams?.relayStatus(),get diagnostics() { return readDiagnostics?.(); },registration:{...configuration,generation},assertActive,direct:approvals?.direct,directReceiver:approvals?.directReceiver,
            allowAuthor:(author: string) => identityData?.allowsRelayAuthor?.(configuration.user, author) ?? true};
          if(configuration.legacyReadOnly && configuration.domains.length === 0 && resources) legacyImages=createLegacyImageBroker(native,resources,owner);
          if(configuration.legacyReadOnly && configuration.domains.length === 0 && native.subscriptions && subscriptions) legacyStreams=createLegacySubscriptionBroker(native.subscriptions,native,subscriptions,owner);
          if(configuration.domains.includes('relay')&&native.subscriptions&&subscriptions)streams=createRelaySubscriptionBroker(native.subscriptions,subscriptions,owner,approvals?.directReceiver);
          if(configuration.domains.includes('outbox')&&native.subscriptions&&outboxStreams)outboxSubscriptions=createOutboxSubscriptionBroker(native.subscriptions,outboxStreams,owner);
          broker = createCapabilityBroker(database, native, owner, queries, request=>streams?.close(request), resources, identityData, outbox,request=>outboxSubscriptions?.close(request), recommendations, approvals?.bookmarks, approvals?.delivery);
        }
        if (event.generation !== generation) return;
        if(event.lane==='legacy-image')void legacyImages?.dispatch(event.token);
        else if(event.lane==='legacy-subscription')legacyStreams?.dispatch(event.token);
        else if(event.lane==='legacy')legacyStreams?.dispatchClose(event.token);
        else if(event.lane==='cvm'){
          if(configuration.cvmProfile&&configuration.domains.includes('cvm'))void cvm?.receive(event.token);
        } else if (event.lane === 'napplet-link') {
          void nappletLinks?.broker.dispatch(event.token, {registration: {...configuration, generation}, assertActive}, nappletLinks.source);
        } else if (event.lane === 'configuration') {
          void config?.dispatch(event.token, {registration: {...configuration, generation}, assertActive});
        } else if (event.lane === 'presentation') {
          void notify?.dispatch(event.token, {registration: {...configuration, generation}, assertActive});
        } else if (event.lane === 'routing') {
          void routing?.dispatch(event.token, {registration: {...configuration, generation}, assertActive});
        } else if (event.lane === 'upload') {
          if (configuration.domains.includes('upload')) uploads?.enqueue(event.token, {...configuration, generation});
        } else if (event.lane === 'approval') {
          if (!configuration.domains.includes('relay') && !configuration.domains.includes('outbox')) return;
          approvals?.service.enqueue(event.token, approvals.destinations(), { ...configuration, generation }, recommendations?.bind,
            (id, snapshot) => approvals.bookmarks?.bind(configuration.user, event.generation, id, snapshot) ?? null,
            (owner, id, template) => approvals.direct?.bind(owner, id, template) ?? null);
        } else if(event.lane==='outbox-subscription')outboxSubscriptions?.dispatch(event.token);
        else if(event.lane==='subscription')streams?.dispatch(event.token);
        else if (event.lane === undefined) void broker!.dispatch(event.token);
      } catch { /* Native expiry or teardown ends unclaimed requests. */ }
    },
  });
}
