import {type ReadCatalog} from '../routing/catalog-read.ts';
import {type NappletDiagnostics} from './napplet-diagnostics.ts';
import {createCatalogRecommendations} from '../napplets/catalog-recommendation.ts';
import {createLegacyImageBroker} from './legacy-image-broker.ts';
import {createLegacySubscriptionBroker} from './legacy-subscription-broker.ts';
import {createOutboxSubscriptionBroker} from '../outbox/subscription-broker.ts';
import {createRelaySubscriptionBroker} from './relay-subscription-broker.ts';
import type {ShellDatabase} from '../storage/database.ts';
import {ShellStorageError} from '../storage/ports.ts';
import {type NappletDescriptor} from '../shell/workspace.ts';
import {createCapabilityBroker} from './capability-broker.ts';
import {identifier} from '../storage/codec.ts';
import type {NativeRegistration} from './capability-protocol.ts';
import type {ReceiverServices} from './capability-services.ts';
import type {CapabilityLane, NativeCapabilityEvent, RuntimeNativePort} from './runtime-owner.ts';

type LaneOwner = Readonly<{registration: NativeRegistration; assertActive(): void}>;
/** The open napplet that a receiver serves, and the checks that end its access. */
export interface ReceiverCard {
  readonly session: NappletDescriptor;
  readonly configuration: Omit<NativeRegistration, 'generation'>;
  assertActive(): void;
  readonly readDiagnostics?: (() => NappletDiagnostics | undefined) | undefined;
  readonly readCatalog?: ReadCatalog | undefined;
}

export function capabilityReceiver(database: ShellDatabase, native: RuntimeNativePort, services: ReceiverServices, card: ReceiverCard) {
  const {approvals, queries, subscriptions, resources, uploads, identityData, notify, config, outbox, outboxStreams, nappletLinks, cvm} = services;
  const {session, configuration, assertActive, readDiagnostics, readCatalog} = card;
  const routing = services.routing?.broker;
  let generation: string | null = null;
  let broker: ReturnType<typeof createCapabilityBroker> | null = null;
  const canSign = approvals?.canSign;
  const recommendations = configuration.domains.includes('lists') && configuration.domains.includes('relay') && queries && canSign
    ? createCatalogRecommendations(configuration.user, queries, () => canSign(configuration.user)) : undefined;
  let streams:ReturnType<typeof createRelaySubscriptionBroker>|null=null;
  let legacyStreams:ReturnType<typeof createLegacySubscriptionBroker>|null=null;
  let legacyImages:ReturnType<typeof createLegacyImageBroker>|null=null;
  let outboxSubscriptions:ReturnType<typeof createOutboxSubscriptionBroker>|null=null;
  const lanes: Record<CapabilityLane, (token: string, owner: LaneOwner) => void> = {
    approval(token, {registration}) {
      if (!configuration.domains.includes('relay') && !configuration.domains.includes('outbox')) return;
      approvals?.service.enqueue(token, approvals.destinations(), registration, recommendations?.bind,
        (id, snapshot) => approvals.bookmarks?.bind(configuration.user, registration.generation, id, snapshot) ?? null,
        (owner, id, template) => approvals.direct?.bind(owner, id, template) ?? null);
    },
    upload(token, {registration}) { if (configuration.domains.includes('upload')) uploads?.enqueue(token, registration); },
    cvm(token) { if (configuration.cvmProfile && configuration.domains.includes('cvm')) void cvm?.receive(token); },
    subscription(token) { streams?.dispatch(token); },
    'outbox-subscription'(token) { outboxSubscriptions?.dispatch(token); },
    'napplet-link'(token, owner) { void nappletLinks?.dispatch(token, owner, session); },
    configuration(token, owner) { void config?.dispatch(token, owner); },
    presentation(token, owner) { void notify?.dispatch(token, owner); },
    routing(token, owner) { void routing?.dispatch(token, owner); },
    'legacy-image'(token) { void legacyImages?.dispatch(token); },
    'legacy-subscription'(token) { legacyStreams?.dispatch(token); },
    legacy(token) { legacyStreams?.dispatchClose(token); },
  };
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
          broker = createCapabilityBroker(database, native, owner, {queries, resources, identityData, outbox, recommendations, bookmarks: approvals?.bookmarks,
            closeRelay: request => streams?.close(request), closeOutbox: request => outboxSubscriptions?.close(request)});
        }
        if (event.generation !== generation) return;
        const owner = {registration: {...configuration, generation}, assertActive};
        if (event.lane === undefined) void broker!.dispatch(event.token);
        else if (Object.prototype.hasOwnProperty.call(lanes, event.lane)) lanes[event.lane](event.token, owner);
      } catch { /* Native expiry or teardown ends unclaimed requests. */ }
    },
  });
}
