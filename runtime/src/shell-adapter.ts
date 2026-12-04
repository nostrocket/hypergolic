import {commonFailure} from '../../src/common/common-contract';
import {parseOutboxClose} from '../../src/outbox/subscription-contract';
import {parseRelayClose} from '../../src/network/relay-subscription-contract';
import {createConfigAdapter} from './config-adapter';
import {createNotifyAdapter} from './notify-adapter';
import { createRoutingAdapter } from './routing-adapter';
import {createListsAdapter} from './lists-adapter';
import { createLinkAdapter } from './link-adapter';
import { createUploadAdapter } from './upload-adapter';
import { createResourceAdapter } from './resource-adapter';
import type { ThemeService } from '@kehto/services';
import type { HostOperationContext, NappletMessage, ServiceRuntimeContext } from '@kehto/runtime';
import type {AppDataPolicy} from '../../src/app-data/app-data-context';
import type {LegacyReadOnlyContext} from '../../src/napplets/legacy-read-only.ts';
import type {ShellAdapter} from '@kehto/shell';
import type {createNativeClient} from './native-client';
import {isNativeMeshContext,type NativeMeshContext} from './mesh-native';
import {createIdentityAdapter} from './identity-adapter';

export type RuntimeMetadata = Readonly<{
  manifestFormat?: 'nip-5d'; aggregateHash: string; identityHash?: string; eventId?: string; appId: string; title: string;
  journalCheckpoint?: boolean; domains: readonly string[]; appData?:AppDataPolicy; mesh?:NativeMeshContext; legacyReadOnly?:LegacyReadOnlyContext; publishTimeoutMs?: number; published: boolean;
}>;

export function createRuntimeShellAdapter(sessionId: string, native: ReturnType<typeof createNativeClient>, captureRecipient: () => () => boolean,
  artifact: RuntimeMetadata, readAccount: (id: string) => Promise<string | undefined>, theme: ThemeService, registerRouting: (context: ServiceRuntimeContext | null) => void): ShellAdapter {
  const unavailable = (): never => { throw new Error('Capability unavailable'); };
  const supported = new Set(artifact.domains.filter(domain => domain !== 'mesh' || artifact.published && isNativeMeshContext(artifact.mesh, sessionId)));
  const routing = createRoutingAdapter(native, captureRecipient);
  const notify = createNotifyAdapter(native, captureRecipient);
  const config = createConfigAdapter(native, captureRecipient);
  const resource = createResourceAdapter(native, captureRecipient, Boolean(artifact.published && artifact.domains.includes('neighbor') && artifact.domains.includes('resource')));
  const upload = createUploadAdapter(native, captureRecipient);
  const capability = async ({ message, send }: HostOperationContext): Promise<void> => { send({ ...await native.request(message) }); };
  const relayPublish = async ({ message, send }: HostOperationContext): Promise<void> => { send({ ...await native.request(message) }); };
  const relaySubscribe = ({message,send}:HostOperationContext):void => {
    const live=captureRecipient();
    try { native.subscribe(message,response=>{if(live())send({...response});}); }
    catch { if(live()){const outbox=message.type==='outbox.subscribe';const request=outbox?parseOutboxClose({type:'outbox.close',id:message.id,subId:message.subId}):parseRelayClose({type:'relay.close',id:message.id,subId:message.subId});send({type:outbox?'outbox.closed':'relay.closed',subId:request.subId,reason:'relay subscription unavailable'});} }
  };
  const relayClose = ({message}:HostOperationContext):void => { native.close(message); };
  const common = {descriptor: {name: 'common', version: '1.0.0'},
    handleMessage(_windowId: string, message: NappletMessage, send: (message: NappletMessage) => void): void {
      const live = captureRecipient();
      void native.request(message).then(response => {if (live()) send(response);}).catch(() => {
        const failure = commonFailure(message, 'relay-timeout');
        if (live() && failure) send(failure as NappletMessage);
      });
    },
  };
  const identity = createIdentityAdapter(native, captureRecipient, readAccount);
  return {
    relayPool: {
      getRelayPool: () => null, trackSubscription: unavailable,
      untrackSubscription: () => {}, openScopedRelay: unavailable,
      closeScopedRelay: () => {}, publishToScopedRelay: () => false,
      selectRelayTier: () => [],
    },
    relayConfig: { addRelay: unavailable, removeRelay: unavailable,
      getRelayConfig: () => ({ discovery: [], super: [], outbox: [] }),
      getNip66Suggestions: () => null },
    windowManager: { createWindow: () => null },
    auth: { getUserPubkey: () => null, getSigner: () => null },
    config: { getNappUpdateBehavior: () => 'banner' },
    hotkeys: { executeHotkeyFromForward: unavailable },
    workerRelay: { getWorkerRelay: () => null },
    crypto: { verifyEvent: async () => false },
    intent: {isAvailable: () => supported.has('intent')},
    lists: {isAvailable: () => supported.has('lists') && supported.has('relay')},
    link: {isAvailable: () => supported.has('link')},
    common: {isAvailable: () => supported.has('common')},
    services: { theme: theme.handler,
      ...(supported.has('config') ? {config: {descriptor: {name: 'config', version: '1.0.0'}, handleMessage: unavailable, onRegistered: registerRouting, onUnregistered: () => registerRouting(null)}} : {}),
      ...(supported.has('notify') ? {notify: {descriptor: {name: 'notify', version: '1.0.0'}, handleMessage: unavailable, onRegistered: registerRouting, onUnregistered: () => registerRouting(null)}} : {}),
      ...(supported.has('intent') ? {intent: {descriptor: {name: 'intent', version: '1.0.0'}, handleMessage: unavailable, onRegistered: registerRouting, onUnregistered: () => registerRouting(null)}} : {}),
      ...(supported.has('inc') ? {inc: {descriptor: {name: 'inc', version: '1.0.0'}, handleMessage: unavailable, onRegistered: registerRouting, onUnregistered: () => registerRouting(null)}} : {}),
      ...(supported.has('lists') && supported.has('relay') ? {lists:createListsAdapter(native,captureRecipient)} : {}),
      ...(supported.has('link') ? {link: createLinkAdapter(native, captureRecipient)} : {}),
      ...(supported.has('upload') ? { upload: { descriptor: { name: 'upload', version: '1.0.0' }, handleMessage: unavailable } } : {}), ...(supported.has('identity') ? { identity } : {}),
      ...(supported.has('resource') ? { resource: { descriptor: { name: 'resource', version: '1.0.0' }, handleMessage: unavailable } } : {}),
      ...(supported.has('common') ? {common} : {}),
      ...(supported.has('count') ? {count:{descriptor:{name:'count',version:'1.0.0'},
        handleMessage(_windowId:string,message:NappletMessage,send:(value:NappletMessage)=>void) {
          if (message.type !== 'count.query' || !('id' in message) || typeof message.id !== 'string') return;
          const live = captureRecipient();
          void native.request(message).then(result => {if (live()) send(result);}, () => {
            if (live()) send({type:'count.query.result',id:message.id,ok:false,error:'count-unavailable'} as NappletMessage);
          });
        }}} : {}),
      ...(supported.has('cvm')?{cvm:{descriptor:{name:'cvm',version:'1.0.0'},handleMessage:unavailable}}:{}),
      ...(supported.has('outbox') ? {outbox: {descriptor: {name: 'outbox', version: '1.0.0'}, handleMessage: unavailable}} : {}),
      ...(supported.has('relay') ? { relay: { descriptor: { name: 'relay', version: '1.0.0' }, handleMessage: unavailable } } : {}) },
    ...((supported.has('storage') || supported.has('relay') || supported.has('resource') || supported.has('upload') || supported.has('intent') || supported.has('inc') || supported.has('notify') || supported.has('config') || supported.has('outbox') || supported.has('common')) ? { operationOverrides: {
      ...(supported.has('config') ? {'config.registerSchema': config, 'config.get': config, 'config.subscribe': config, 'config.unsubscribe': config, 'config.openSettings': config} : {}),
      ...(supported.has('notify') ? {'notify.send': notify, 'notify.dismiss': notify, 'notify.badge': notify, 'notify.channel.register': notify, 'notify.permission.request': notify} : {}),
      ...(supported.has('intent') ? { 'intent.invoke': routing, 'intent.available': routing, 'intent.handlers': routing } : {}),
      ...(supported.has('inc') ? { 'inc.subscribe': routing, 'inc.unsubscribe': routing, 'inc.emit': routing, 'inc.channel.open': routing, 'inc.channel.list': routing, 'inc.channel.emit': routing, 'inc.channel.broadcast': routing, 'inc.channel.close': routing } : {}),
      ...(supported.has('upload') ? { 'upload.info': upload, 'upload.upload': upload, 'upload.status': upload } : {}),
      ...(supported.has('resource') ? { 'resource.info': resource, 'resource.bytes': resource, 'resource.bytesMany': resource, 'resource.cancel': resource } : {}),
      ...(supported.has('storage') ? { 'storage.get': capability, 'storage.set': capability, 'storage.remove': capability, 'storage.keys': capability } : {}),
      ...(supported.has('outbox') ? {'outbox.query': relayPublish, 'outbox.getEvent': relayPublish, 'outbox.resolveRelays': relayPublish, 'outbox.publish': relayPublish, 'outbox.subscribe': relaySubscribe, 'outbox.close': relayClose} : {}),
      ...(supported.has('relay') ? { 'relay.publish': relayPublish, 'relay.query': relayPublish, 'relay.subscribe': relaySubscribe, 'relay.close': relayClose } : {}),
    } } : {}),
    capabilities: {
      ...(artifact.appData?{appData:artifact.appData}:{}),
      disabledDomains: ['count','lists','link', 'upload', 'resource', 'relay', 'identity', 'storage', 'intent', 'inc', 'keys', 'media', 'notify', 'config', 'outbox', 'common', 'cvm', 'mesh'].filter(domain => !supported.has(domain)),
      resolveEnvironment: () => ({ domains: [...supported], services: ['theme', ...(supported.has('identity') ? ['identity'] : [])] }),
    },
  };
}
