import {UPDATE_RESOURCE_GUEST_MS} from '../../src/resources/resource-update';
import {createRuntimeShellAdapter, type RuntimeMetadata} from './shell-adapter';
import {createNeighborSession} from './neighbor-session';
import {injectNeighborFacade, installNeighborFacade} from './neighbor-guest';
import {checkGamepadIsolation} from './gamepad-isolation';
import {createGamepadSession} from './gamepad-session';
import {installGamepad, grantedGamepad, browserGamepad, injectGamepad, guardGamepadEvents, projectBrowserGamepad} from './gamepad-guest';
import {catalogBinding, systemBinding, installSnapshotFacade, snapshotMethods, injectSnapshotFacade, snapshotReceiver} from './snapshot-guest';
import {installFileFacade, injectFileFacade, fileReceiver} from './file-guest';
import { bindFrameListeners, createGuestFrame, createLoadHandler } from './guest-frame';
import { NAPPLET_LINK_LEASE_MS } from '../../src/links/link-contract';
import {createLegacyImageMount} from './legacy-image-mount';
import {injectReviewedPresentation} from './reviewed-presentation';
import {injectCreatorUpload} from './reviewed-creator-upload';
import {supportsWorkspaceJournalCheckpoint} from '../../src/napplets/workspace-journal-checkpoint';
import {journalBinding} from './reviewed-workspace-journal';
import {injectEmojiImages} from './reviewed-emoji-images';
import {reviewedPresentationApp} from './reviewed-presentation-pin';
import {supportsMappletsTouchSelection} from './reviewed-mapplets-touch';
import {PRIVATE_BOOKMARK_LIST} from '../../src/runtime/capability-protocol';
import {installOutboxDelivery} from './outbox-delivery-guest';
import {createGuestPort} from './guest-port';
import {installPortLiveness} from './port-lifetime';
import {validEnvelope, rejectEnvelope} from './guest-envelope';
import {createLegacyDocumentGuard} from './legacy-lifecycle';
import {createLegacyMount} from './legacy-mount';
import {injectLegacyReadOnly, injectLegacyLongformLayout} from './legacy-guest';
import {injectLegacyRecipeModules} from './legacy-modules';
import {createMeshGuestReceiver, isNativeMeshContext} from './mesh-native.ts';
import {injectMeshFacade, meshBinding} from './mesh-guest.ts';
import {createCvmGuestReceiver} from './cvm-native';
import {createCvmDirectoryRouter} from './cvm-directory-router';
import {CVM_DIRECTORY_PROFILE} from '../../src/cvm/cvm-profile';
import {injectCvmFacade, installCvmFacade} from './cvm-guest';
import './legacy-webview';
import { deliverMediaEvent, injectMediaFacade, installMediaFacade } from './media-guest';
import { guestMessageReceiver, handleMediaRequest } from './guest-message-receiver';
import {routeDirectRelay} from './direct-relay';
import { injectAndroidGuestHelpers } from './android-guest-helpers';
import { installCloseCheck, CLOSE_CHECK_SERVICE } from './close-check';
import { injectSupportReport } from './support-report';
import { createGuestRouting } from './intent-delivery';
import {createIntentAddressReceiver} from './intent-address';
import { bindResourceMedia, injectResourceMediaGate, isRuntimeGamepadFocused, isRuntimeInputActive } from './resource-media';
import { createKeysSession } from './keys-adapter';
import {
  createShellBridge, injectNappletNamespacePrelude, originRegistry,
  resolveShellEnvironment, type ShellAdapter,
} from '@kehto/shell';
import { createShellTheme } from './shell-theme';
import { createSessionAccount } from './identity-adapter';
import { createNativeClient, type NativeHost } from './native-client';
import { publishedCspParts, readPublishedArtifact } from './published-artifact';
import { ensureSecureRandomUuid, secureUuidV4 } from './secure-random-compat';

type FailureCode = 'invalid-session' | 'bridge-unavailable' | 'fixture-integrity'
  | 'artifact-integrity' | 'gamepad-isolation' | 'runtime-bootstrap' | 'runtime-timeout' | 'frame-navigation';
type HostDiagnostic = { type: 'ready'; sessionId: string }
  | { type: 'error'; sessionId: string; code: FailureCode };
const hostWindow = window as Window & { HypergolicHost?: NativeHost };
const parameters = new URL(window.location.href).searchParams;
const sessionId = parameters.get('sessionId') ?? '';
const source = parameters.get('source');
const fixtureName = parameters.get('fixture') ?? '';
const fixture = source === null && Object.prototype.hasOwnProperty.call(__BUNDLED_FIXTURES__, fixtureName) ? __BUNDLED_FIXTURES__[fixtureName] : undefined;
let stopped = false;
let cleanup: (() => void) | undefined;
function stop(): boolean {
  if (stopped) return false;
  stopped = true;
  const dispose = cleanup;
  cleanup = undefined;
  dispose?.();
  return true;
}
window.addEventListener('pagehide', stop, { once: true });

function diagnostic(value: HostDiagnostic): void {
  const encoded = JSON.stringify(value);
  if (encoded.length > 2048) return;
  try { hostWindow.HypergolicHost?.postMessage(encoded); } catch { /* native teardown */ }
}
function fail(code: FailureCode): void {
  if (!stop()) return;
  const message = document.createElement('p');
  message.setAttribute('role', 'alert');
  message.textContent = code === 'gamepad-isolation'
    ? 'This WebView cannot isolate controller input. Update the system software to open napplets.'
    : 'The napplet could not be loaded.';
  document.body.replaceChildren(message);
  diagnostic({ type: 'error', sessionId, code });
}

const csp = [
  "default-src 'none'", "script-src 'unsafe-inline' 'wasm-unsafe-eval'",
  "style-src 'unsafe-inline'", 'img-src data: blob:', 'font-src data:',
  "connect-src 'none'", "webrtc 'block'", "worker-src 'none'", "child-src 'none'", "frame-src 'none'",
  "media-src 'none'", "object-src 'none'", "manifest-src 'none'", "base-uri 'none'",
  "form-action 'none'",
].join('; ');

/** Only fixed generated HTML whose bytes were independently verified is admitted. */
function injectCsp(html: string, policy: string): string {
  if (!/^<!doctype html>\s*<html lang="en">\s*<head>/i.test(html)) {
    throw new Error('Unexpected fixture structure');
  }
  return html.replace('<head>', `<head><meta http-equiv="Content-Security-Policy" content="${policy}">`);
}
async function digest(value: string): Promise<string> {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return [...new Uint8Array(hash)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

function approvalTimeouts(artifact: RuntimeMetadata): Readonly<Record<string, number>> {
  return Object.freeze({
    ...(artifact.published && artifact.domains.includes('neighbor') && artifact.domains.includes('resource')
      ? {'resource.neighborUpdate': UPDATE_RESOURCE_GUEST_MS} : {}),
    ...(artifact.domains.includes('fs') ? {'fs.pickFile':122_000} : {}),
    ...(artifact.domains.includes('link') ? {'link.openNapplet': NAPPLET_LINK_LEASE_MS + 5_000} : {}),
    ...(artifact.domains.includes('relay')
      ? { 'relay.publish': artifact.publishTimeoutMs ?? 660_000 } : {}),
    ...(artifact.domains.includes('lists') ? {'lists.add':690_000,'lists.remove':690_000} : {}),
    ...(artifact.domains.includes('outbox') ? { 'outbox.publish': 660_000 } : {}),
    ...(artifact.domains.includes('common') ? {'common.follow':660_000,'common.unfollow':660_000,'common.react':660_000,'common.report':660_000}:{}),
  });
}

function createGuestEndpoint(artifact: RuntimeMetadata, hooks: ShellAdapter, sendInputState?: (value: object) => void) {
  const bridge = createShellBridge(hooks);
  const identity = Object.freeze({ dTag: artifact.appId, aggregateHash: artifact.identityHash ?? artifact.aggregateHash });
  const resolved = resolveShellEnvironment(hooks, identity);
  // Mesh uses the private native lane, outside the SDK's fixed domain catalogue.
  const nativeMesh = artifact.published && artifact.domains.includes('mesh') && isNativeMeshContext(artifact.mesh, sessionId);
  const projectedDomains = ['shell', ...resolved.capabilities.domains];
  if (nativeMesh) projectedDomains.push('mesh');
  for (const domain of ['fs', 'gamepad', 'neighbor', 'catalog', 'system']) {
    if (artifact.domains.includes(domain) && !projectedDomains.includes(domain)) projectedDomains.push(domain);
  }
  const environment = {...resolved, capabilities: {...resolved.capabilities,
    domains: Object.freeze(projectedDomains)},
    services: [...resolved.services, CLOSE_CHECK_SERVICE]};
  const frame = createGuestFrame(artifact.title);
  const source = frame.contentWindow;
  if (!source) { bridge.destroy(); throw new Error('Frame unavailable'); }
  const media = bindResourceMedia(source, frame, sendInputState);
  let policy = csp;
  if (artifact.legacyReadOnly) {
    policy = policy.replace("script-src 'unsafe-inline' 'wasm-unsafe-eval'", "script-src 'unsafe-inline' blob:");
  } else {
    const workerLab = !artifact.published && artifact.appId === 'ux-lab';
    if (workerLab || reviewedPresentationApp(artifact) === 'mapplets') {
      policy = policy.replace("worker-src 'none'", "worker-src blob:");
    }
    if (artifact.domains.some(domain => domain === 'resource' || domain === 'media')) {
      policy = policy.replace("media-src 'none'", 'media-src blob:');
    }
  }
  originRegistry.register(source, sessionId, identity);
  originRegistry.setEnvironment(source, environment);
  function destroyFrame(closeNative: () => void) {
    bridge.runtime.destroyWindow(sessionId);
    originRegistry.unregister(sessionId);
    closeNative();
    bridge.destroy();
    frame.remove();
    frame.removeAttribute('srcdoc');
  }
  return { bridge, frame, source, media, environment, policy, destroyFrame };
}

function guestStartup() {
  let ready = false;
  const deadline = window.setTimeout(() => fail('runtime-timeout'), 10_000);
  const cancel = () => window.clearTimeout(deadline);
  return {
    isReady: () => ready,
    cancel,
    complete() {
      if (ready) return false;
      ready = true;
      cancel();
      diagnostic({type:'ready', sessionId});
      return true;
    },
  };
}

function nativeGuestServices(artifact: RuntimeMetadata, live: () => boolean, send: (message: unknown) => void,
  account: ReturnType<typeof createSessionAccount>, routing: ReturnType<typeof createGuestRouting>, afterDelivery:(ack:()=>void)=>void) {
  return createNativeClient(hostWindow.HypergolicHost!, sessionId, {
    ...(artifact.domains.includes('identity') && {onIdentity:account.update,onIdentityRetired:(key:string,ack:()=>void)=>{
      account.update(key,true);
      afterDelivery(ack);
    }}),
    requestTimeoutsMs:approvalTimeouts(artifact),
    ...(artifact.published && artifact.mesh && {mesh:artifact.mesh}),
    onRouting:routing.deliver,
    onMedia:message => { if (artifact.published && artifact.domains.includes('media') && live()) send(message); },
    onCvm:message => { if (artifact.domains.includes('cvm') && live()) send(message); },
  });
}

function runtimeDispatch(artifact: RuntimeMetadata, bridge: ReturnType<typeof createGuestEndpoint>['bridge'],
  source: Window, startup: ReturnType<typeof guestStartup>, mesh: ReturnType<typeof createMeshGuestReceiver> | null, markReady: () => void) {
  let dispatchWindow: ReturnType<typeof bridge.bindPort> | undefined;
  function prepare(value: unknown) {
    if (dispatchWindow || !value || typeof value !== 'object' || Array.isArray(value)) return;
    const type = (value as {type?: unknown}).type;
    if (typeof type !== 'string' || type.length > 64) return;
    const domain = type.startsWith('hypergolic.neighbor.') ? 'neighbor' : type.split('.')[0]!;
    const startsGuest = type === 'shell.ready' ? validEnvelope(value) :
      type === 'hypergolic.gamepad.subscribe' || artifact.domains.includes(domain);
    if (!startsGuest) return;
    // Use the same verified endpoint registration without changing this guest's window transport.
    dispatchWindow = bridge.bindPort(source, 'null', message => source.postMessage(message, '*'));
    markReady();
  }
  function dispatch(event: MessageEvent) {
    if (mesh?.receive(event)) return;
    if (event.origin !== 'null' || event.ports.length !== 0) {
      for (const unused of event.ports) unused.close();
      return;
    }
    if (!validEnvelope(event.data)) {
      if (startup.isReady() && bridge.runtime.sessionRegistry.getEntryByWindowId(sessionId)) rejectEnvelope(event, source, artifact.domains);
      return;
    }
    // This lane uses window replies. Owner-only data requires the bound private MessagePort.
    if (event.data?.type === 'identity.getList' &&
        (event.data.listType === PRIVATE_BOOKMARK_LIST || event.data.visibility === 'private')) {
      source.postMessage({type:'identity.getList.result',id:event.data.id,entries:[],error:'private bookmarks require a private channel'}, '*');
      return;
    }
    if (event.data?.type === 'identity.getBlocked') {
      source.postMessage({type:'identity.getBlocked.result',id:event.data.id,pubkeys:[],error:'block list requires a private channel'}, '*');
      return;
    }
    if (event.data?.type === 'identity.getZaps') {
      source.postMessage({type:'identity.getZaps.result',id:event.data.id,zaps:[],error:'zap receipts require a private channel'}, '*');
      return;
    }
    if (event.data?.type === 'outbox.publish' && event.data.options?.deliveryId !== undefined) {
      source.postMessage({type:'outbox.publish.result',id:event.data.id,ok:false,error:'durable delivery requires a private channel'}, '*');
      return;
    }
    // Kehto enforces the session and its frozen capabilities before dispatch.
    dispatchWindow?.(event.data);
  }
  return {prepare, dispatch};
}

function routeDeliveryRequest(value: unknown, native: ReturnType<typeof createNativeClient>, send: (value: unknown) => void) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const request = value as Record<string,unknown>;
  if (request.type !== 'outbox.deliveryStatus' && request.type !== 'outbox.cancelDelivery') return false;
  const {id,deliveryId,type} = request;
  if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/u.test(id)) return true;
  const denial = () => send({type:type+'.result',id,error:'delivery unavailable'});
  if (Object.keys(request).length !== 3 || typeof deliveryId !== 'string' || !/^[A-Za-z0-9_-]{16,96}$/u.test(deliveryId)) {
    denial();
    return true;
  }
  void native.request({type,id,deliveryId} as Parameters<typeof native.request>[0]).then(send,denial);
  return true;
}

function mount(artifact: RuntimeMetadata) {
  let legacyGuard: ReturnType<typeof createLegacyDocumentGuard> | undefined;
  const live = () => !stopped && frame.contentWindow === source && (artifact.legacyReadOnly !== undefined ? legacyGuard?.isActive() === true : startup.isReady() && bridge.runtime.sessionRegistry.getEntryByWindowId(sessionId) !== undefined);
  const privatePort = !artifact.published || artifact.journalCheckpoint === true || (artifact.manifestFormat === 'nip-5d' && !artifact.legacyReadOnly);
  const routing = createGuestRouting(artifact.domains, sessionId, live,
    () => { void native.routing({type: 'routing.__register'}).catch(() => {}); }, () => fail('runtime-bootstrap'),
    privatePort ? message => guestPort?.send(message) : undefined);
  const sendGuest = (message: unknown) => {
    if (guestPort) guestPort.send(message);
    else source.postMessage(message, '*');
  };
  const account = createSessionAccount(message => native.request(message), live, pubkey => sendGuest({type:'identity.changed', pubkey}));
  const native = nativeGuestServices(artifact, live, sendGuest, account, routing, ack=>guestPort?.afterDelivery(ack));
  const shellTheme = createShellTheme(theme => bridge.publishTheme(theme));
  const hooks = createRuntimeShellAdapter(sessionId, native, () => {
    const entry = bridge.runtime.sessionRegistry.getEntryByWindowId(sessionId);
    return () => !stopped && entry !== undefined && bridge.runtime.sessionRegistry.getEntryByWindowId(sessionId) === entry;
  }, artifact, account.read, shellTheme.theme, routing.setContext);
  const { bridge, frame, source, media, environment, policy, destroyFrame } = createGuestEndpoint(artifact, hooks,
    privatePort && (artifact.domains.includes('keys') || artifact.journalCheckpoint) ? sendGuest : undefined);
  const gamepad = artifact.legacyReadOnly ? undefined : createGamepadSession(sessionId, artifact.domains.includes('gamepad'), sendGuest, live, isRuntimeGamepadFocused);
  const hasMedia = artifact.published && artifact.domains.includes('media');
  const startup = guestStartup();
  const legacyMount = createLegacyMount(artifact.legacyReadOnly, artifact.appId, frame, source, native, live,
    () => fail('frame-navigation'), startup.complete);
  legacyGuard = legacyMount?.guard;
  const legacyNonce = legacyMount?.nonce ?? null;
  const legacyImages = legacyMount ? createLegacyImageMount(frame, source, legacyMount.nonce, native, legacyMount.guard,
    () => !stopped && frame.contentWindow === source) : null;
  const legacy = legacyMount?.receiver;
  const mesh = artifact.published && isNativeMeshContext(artifact.mesh, sessionId) && artifact.domains.includes('mesh')
    ? createMeshGuestReceiver(frame, source, native.mesh, live, sendGuest) : null;
  const keys = artifact.domains.includes('keys') ? createKeysSession(sendGuest, () =>
    live() && isRuntimeInputActive() && document.hasFocus() && document.activeElement === frame, native.keys) : null;
  const closeCheck = installCloseCheck(source, live,
    (id, state) => hostWindow.HypergolicHost?.postMessage(JSON.stringify({type: 'close-check.result', sessionId, id, state})),
    artifact.journalCheckpoint ? {idle: () => frame.inert && native.idleForCheckpoint(), send:sendGuest} : undefined);
  const markReady = () => {
    if (!bridge.runtime.sessionRegistry.getEntryByWindowId(sessionId) || !startup.complete()) return;
    if ((keys || artifact.journalCheckpoint) && privatePort) media.refresh();
    keys?.refresh();
    if (artifact.domains.includes('notify')) void native.notify({type: 'notify.__register'}).catch(() => {});
    routing.ready();
  };
  const directory = artifact.cvmProfile === CVM_DIRECTORY_PROFILE ? createCvmDirectoryRouter(
    (message, timeoutMs) => native.request(message, undefined, timeoutMs), native.cvm, live,
    pubkey => sendGuest({type:'hypergolic.private.cvm-open', pubkey})) : null;
  const cvm = artifact.domains.includes('cvm') ? createCvmGuestReceiver(sendGuest, directory?.call ?? native.cvm, live) : null;
  const snapshots = snapshotReceiver(artifact.domains, native.request, sendGuest, live);
  const files = artifact.domains.includes('fs') ? fileReceiver(native.request,sendGuest,live,() => isRuntimeInputActive() && document.hasFocus()) : undefined;
  const neighbor = createNeighborSession(artifact.domains, native.request, sendGuest, live);
  const intentAddress = createIntentAddressReceiver(artifact.domains.includes('intent'), live, sendGuest);
  const enforcePrivateChannel = artifact.published || fixtureName === 'napplet-discovery' || fixtureName === 'nap-support';
  const guestPort = privatePort ? createGuestPort(frame, source, bridge, artifact.domains, account.current, routing.consume,
    {enforcePrivateChannel, direct: artifact.published && artifact.domains.includes('relay') ?
      value => live() && routeDirectRelay(value, native, sendGuest, live) : undefined, delivery: artifact.published && artifact.domains.includes('outbox') ? value => routeDeliveryRequest(value,native,sendGuest) : undefined, snapshots, intentAddress, neighbor:neighbor.receive, gamepad:gamepad?.receive, keys, cvm, files, checkpoint:artifact.journalCheckpoint ? closeCheck.checkpointResult : undefined, mesh:mesh?.receiveValue, media:value => handleMediaRequest(value, hasMedia ? native.sendMedia : null, sendGuest)}, markReady, () => fail('runtime-bootstrap')) : null;
  const receiveGuest = guestMessageReceiver(frame, source, {
    domains: artifact.domains, routing, keys, intentAddress, account: account.current, sendMedia: hasMedia ? native.sendMedia : null,
    cvm, files, snapshots, neighbor:neighbor.receive, gamepad:gamepad?.receive,
    closed: () => stopped, live,
    ...runtimeDispatch(artifact, bridge, source, startup, mesh, markReady),
  });
  const failed = () => fail('frame-navigation');
  const loaded = createLoadHandler(frame, source, media, legacyGuard, failed);
  const receive = legacyMount ? (event: MessageEvent) => legacyMount.guard.receive(event, value => {
    if (!legacyImages?.receive(value)) legacy?.receive(value);
  }) : guestPort?.receive ?? receiveGuest;
  const unbind = bindFrameListeners(frame, source, event => {
    if (!legacyMount && closeCheck.windowReply(event)) return;
    receive(event);
  }, loaded, failed);
  cleanup = (): void => {
    const services = [files, directory, neighbor, gamepad, guestPort, shellTheme, closeCheck, routing,
      mesh, legacyImages, legacyMount, keys, media];
    for (const service of services) service?.close();
    startup.cancel();
    unbind();
    destroyFrame(() => native.destroy());
  };
  return {frame, environment, policy, legacyNonce, privatePort};
}

// Mount listeners receive metadata only, so they cannot retain the original HTML.
async function renderGuest(artifact: RuntimeMetadata, rawHtml: string): Promise<void> {
  const probe = checkGamepadIsolation();
  cleanup = probe.close;
  const isolated = await probe.result;
  cleanup = undefined;
  if (stopped) return;
  if (!isolated) { fail('gamepad-isolation'); return; }
  const {frame, environment, policy, legacyNonce, privatePort} = mount(artifact);
  const [prefix, withCsp] = artifact.published
    ? publishedCspParts(rawHtml, policy) : ['', injectCsp(rawHtml, policy)] as const;
  if (legacyNonce) {
    const modules = artifact.appId === 'recipe-cards' ? injectLegacyRecipeModules(withCsp) : withCsp;
    const layout = artifact.appId === 'longform' ? injectLegacyLongformLayout(modules) : modules;
    frame.srcdoc = prefix + guardGamepadEvents(injectLegacyReadOnly(injectAndroidGuestHelpers(injectResourceMediaGate(layout)), legacyNonce));
    return;
  }
  const presentation = injectReviewedPresentation(injectEmojiImages(withCsp, artifact), artifact);
  const guest = injectAndroidGuestHelpers(injectResourceMediaGate(presentation, supportsMappletsTouchSelection(artifact)));
  const withDiagnostics = !artifact.published && fixtureName === 'nap-support' ? injectSupportReport(guest) : guest;
  const hasMesh = artifact.published && artifact.domains.includes('mesh') && isNativeMeshContext(artifact.mesh, sessionId);
  const injected = injectNappletNamespacePrelude(injectCreatorUpload(withDiagnostics, artifact), {
    ...environment.capabilities, privatePort,
    guestBindings: [
      [installPortLiveness],
      ...(artifact.published && artifact.domains.includes('outbox') ? [[installOutboxDelivery, secureUuidV4] as const] : []),
      [artifact.domains.includes('gamepad') ? grantedGamepad : browserGamepad, installGamepad, projectBrowserGamepad],
      ...(artifact.domains.includes('neighbor') ? [[installNeighborFacade, secureUuidV4] as const] : []),
      ...(artifact.domains.includes('catalog') ? [[catalogBinding, installSnapshotFacade, secureUuidV4, snapshotMethods] as const] : []),
      ...(artifact.domains.includes('system') ? [[systemBinding, installSnapshotFacade, secureUuidV4, snapshotMethods] as const] : []),
      ...(artifact.domains.includes('fs') ? [[installFileFacade, secureUuidV4] as const] : []),
      ...(artifact.journalCheckpoint ? [journalBinding] : []),
      ...(hasMesh ? [meshBinding] : []),
      ...(artifact.domains.includes('media') ? [[installMediaFacade, deliverMediaEvent] as const] : []),
      ...(artifact.domains.includes('cvm') ? [[installCvmFacade, secureUuidV4] as const] : []),
    ],
    requestTimeoutsMs: approvalTimeouts(artifact),
  });
  const withNeighbor = !privatePort && artifact.domains.includes('neighbor') ? injectNeighborFacade(injected) : injected;
  const withCatalog = !privatePort && artifact.domains.includes('catalog') ? injectSnapshotFacade(withNeighbor, 'catalog') : withNeighbor;
  const withSystem = !privatePort && artifact.domains.includes('system') ? injectSnapshotFacade(withCatalog, 'system') : withCatalog;
  const withFiles = !privatePort && artifact.domains.includes('fs') ? injectFileFacade(withSystem) : withSystem;
  const withGamepad = privatePort ? withFiles : injectGamepad(withFiles, artifact.domains.includes('gamepad'));
  const withMedia=!privatePort && artifact.published && artifact.domains.includes('media') ? injectMediaFacade(withGamepad) : withGamepad;
  const withCvm = !privatePort && artifact.published && artifact.domains.includes('cvm') ? injectCvmFacade(withMedia) : withMedia;
  frame.srcdoc = prefix + guardGamepadEvents(!privatePort && hasMesh ? injectMeshFacade(withCvm) : withCvm);
}

async function start(): Promise<void> {
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(sessionId)) { fail('invalid-session'); return; }
  if (window.parent !== window || typeof hostWindow.HypergolicHost?.postMessage !== 'function') {
    fail('bridge-unavailable'); return;
  }
  try {
    ensureSecureRandomUuid();
    if (source === 'published') {
      if (Array.from(parameters).length !== 2 || parameters.get('fixture') !== null) { fail('artifact-integrity'); return; }
      const {html, metadata, identityHash} = await readPublishedArtifact(hostWindow.HypergolicHost!, sessionId);
      const {appId, version: aggregateHash, domains, appData, mesh, legacyReadOnly, snapshot, root, cvmProfile} = metadata;
      if (!stopped) await renderGuest({aggregateHash, identityHash, ...(metadata.manifestFormat && {manifestFormat:metadata.manifestFormat}), eventId: metadata.eventId, appId, title: root?.title ?? snapshot?.title ?? appId, domains,...(appData?{appData:appData.policy}:{}), ...(mesh ? {mesh} : {}), ...(legacyReadOnly ? {legacyReadOnly} : {}), ...(cvmProfile ? {cvmProfile} : {}),
        journalCheckpoint: domains.includes('storage') && supportsWorkspaceJournalCheckpoint(metadata), published: true}, html);
      return;
    }
    if (source !== null || !fixture) { fail('fixture-integrity'); return; }
    const {html, sha256, ...metadata} = fixture;
    const actual = await digest(html);
    if (actual !== sha256 || await digest(`${actual} /index.html\n`) !== metadata.aggregateHash) {
      fail('fixture-integrity'); return;
    }
    if (!stopped) await renderGuest({...metadata, published: false}, html);
  } catch { fail(source === 'published' ? 'artifact-integrity' : 'runtime-bootstrap'); }
}
void start();
