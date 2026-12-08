import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
import {mock} from 'node:test';

// Drive a render after each carrier event. The real hook owns the screen, errors
// and operation generation. Only the renderer and the hardware promises are replaced.
let cursor = 0;
const slots:unknown[] = [];
const effects: (() => unknown)[] = [];
function useState<T>(initial:T | (() => T)): [T, (next: T | ((old: T) => T)) => void] {
  const index = cursor++;
  if (index === slots.length) slots.push(typeof initial === 'function' ? (initial as () => T)() : initial);
  return [slots[index] as T, next => {
    slots[index] = typeof next === 'function' ? (next as (old: T) => T)(slots[index] as T) : next;
  }];
}
const source = (path:string) => new URL('../../src/' + path, import.meta.url).href;
const hook = source('shell/useEncounterInvite.ts');
const link = source('shell/nearby-link.ts');
const pending:{uri:string; reject:(error:Error)=>void}[] = [];
const scans:(()=>Promise<string>)[] = [];
const noop = () => {};
let cancelledOffers = 0;
mock.module('react', {exports:{
  useState, useRef:<T,>(initial:T) => useState({current:initial})[0],
  useEffect:(effect: () => unknown) => effects.push(effect), useCallback:(fn: unknown) => fn,
  useSyncExternalStore:(_subscribe:unknown, read:()=>unknown) => read(),
}});
mock.module(source('neighbor/encounter.ts'), {exports:{
  createEncounterInvite:async (_owner:unknown, uri:string) => ({uri}),
  cancelEncounterInvite:() => { cancelledOffers++; }, encounterStatus:()=>null,
  parseEncounterInvite:(uri:string) => {
    if (uri === 'expired') throw new Error('Invitation expired');
    if (uri === 'bad') throw new Error('Invalid invitation');
    return {uri, issuer:'issuer', name:'Studio', expiresAt:1};
  },
  requestEncounterInvite:noop, subscribeEncounter:noop,
}});
mock.module(source('shell/nearby-invite-carriers.ts'), {exports:{nearbyInviteCarriers:{
  image:async (uri:string) => 'code-' + uri,
  cancel:async () => {},
  scan:() => scans.shift()!(),
  tap:() => scans.shift()!(),
  present:(uri:string) => new Promise<void>((_resolve, reject) => { pending.push({uri, reject}); }),
}}});
let openCount = 0;
let nativePhase = 'idle';
const nativeState = () => ({phase:nativePhase, transport:'bluetooth', session:nativePhase === 'idle' ? '' : 'radio', code:'', detail:''});
let answerPermissions!: (value: Record<string, string>) => void;
const catalog = {management: async () => ({}), storageUsage: async () => ({})};
mock.module('react-native', {exports:{
  Platform: {OS: 'android'}, Linking: {},
  PermissionsAndroid: {
    PERMISSIONS: {BLUETOOTH_ADVERTISE: 'advertise', BLUETOOTH_CONNECT: 'connect', BLUETOOTH_SCAN: 'scan'},
    RESULTS: {GRANTED: 'granted'},
    requestMultiple: () => new Promise(resolve => { answerPermissions = resolve; }),
  },
}});
mock.module(source('neighbor/native.ts'), {exports:{neighborLink:{
  proximity: () => 'available', status: async () => nativeState(), bluetooth: async () => { openCount++; nativePhase = 'inviting'; },
}}});
mock.module(source('neighbor/broker.ts'), {exports:{beginNeighborPair: noop}});
mock.module(source('neighbor/catalog-native.ts'), {exports:{getNeighborCatalog: async () => catalog}});
mock.module(source('neighbor/link-service.ts'), {exports:{
  refreshNearbyConnections: async () => {}, subscribeNearbySettings: () => noop,
}});
const metro = registerHooks({resolve(specifier, context, next) {
  if ((context.parentURL === hook || context.parentURL === link || context.parentURL === source('shell/useNearbyDirectory.ts'))
      && specifier.startsWith('.') && !specifier.endsWith('.ts')) return next(specifier + '.ts', context);
  return next(specifier, context);
}});
const {receiverSheetVisible, useEncounterInvite} = await import('../../src/shell/useEncounterInvite.ts');
const owner = {user:'tester', assertActive:noop};
let startInvite = async () => ({session:'radio'});
function render() {
  cursor = 0;
  return useEncounterInvite(owner, startInvite);
}
function visible(uri:string, presenting:boolean, tab:'qr'|'tap' = 'tap') {
  assert.deepEqual(render().screen, {kind:'sender', channelKey:uri, invite:{uri}, image:'code-' + uri, tab, presenting, session:'radio'});
}
const cancelled = (message:string) => Object.assign(new Error(message), {code:'ERR_CANCELED'});
try {
  await render().issue('first');
  visible('first', false, 'qr');
  const first = render().present();
  visible('first', true);
  await render().present();
  assert.equal(pending.length, 1, 'A displayed active presentation cannot be armed twice');
  pending[0]!.reject(cancelled('The invitation session expired.'));
  await first;
  visible('first', false);
  assert.equal(render().problem, null);

  const second = render().present();
  assert.equal(pending[1]!.uri, pending[0]!.uri, 'Expiry preserves the original invite');
  pending[1]!.reject(new Error('NFC unavailable'));
  await second;
  visible('first', false);
  assert.deepEqual(render().problem, {message:'Couldn’t share by tapping.', fix:'qr', label:'Show QR instead'});

  const old = render().present();
  render().close();
  await render().issue('second');
  const current = render().present();
  pending[2]!.reject(new Error('Previous operation failed late'));
  await old;
  visible('second', true);
  assert.equal(render().problem, null);

  pending[3]!.reject(cancelled('Invitation session cancelled.'));
  await current;
  visible('second', false);
  assert.equal(render().problem, null);

  render().intro();
  assert.ok(receiverSheetVisible(render().screen));
  let finishScan!: (value: string) => void;
  scans.push(() => new Promise(resolve => { finishScan = resolve; }));
  const reading = render().read('scan');
  assert.equal(render().screen.kind, 'opening');
  assert.ok(receiverSheetVisible(render().screen), 'The sheet presenting the camera stays open');
  finishScan('current');
  await reading;
  const review = render().screen;
  assert.equal(review.kind, 'review');
  assert.ok(receiverSheetVisible(review), 'The same sheet hosts Join after the camera dismisses');
  if (review.kind === 'review') assert.equal(review.joining, false);
  render().close();
  assert.equal(receiverSheetVisible(render().screen), false);

  // Scanning: each failure stays in the join sheet with its cause and fix, and clears on retry or close.
  scans.push(async () => { throw new Error('Camera permission required.'); });
  await render().read('scan');
  assert.deepEqual(render().screen, {kind:'intro'});
  assert.deepEqual(render().problem, {message:'Camera access is off.', fix:'settings', label:'Open settings'});
  scans.push(async () => 'expired');
  await render().read('scan');
  assert.deepEqual(render().problem, {message:'This invite has expired. Ask them for a new code.', fix:'scan', label:'Scan again'});
  scans.push(async () => 'bad');
  await render().read('scan');
  assert.equal(render().problem?.fix, 'scan');
  assert.match(render().problem!.message, /isn’t a current Nearby code/);
  scans.push(async () => { throw cancelled('Scan cancelled.'); });
  await render().read('scan');
  assert.equal(render().problem, null, 'Cancelling the camera is not an error');
  assert.deepEqual(render().screen, {kind:'intro'});
  scans.push(async () => { throw new Error('Camera preview stopped.'); });
  await render().read('scan');
  assert.equal(render().problem?.fix, 'retry');
  render().close();
  assert.equal(render().problem, null);
  assert.deepEqual(render().screen, {kind:'idle'});
  scans.push(async () => 'good');
  await render().read('scan');
  assert.deepEqual(render().screen, {kind:'review', invite:{uri:'good', issuer:'issuer', name:'Studio', expiresAt:1}, joining:false});
  assert.equal(render().problem, null);

  await render().join({uri:'good', issuer:'issuer', name:'Studio', expiresAt:1});
  assert.deepEqual(render().screen, {kind:'review', invite:{uri:'good', issuer:'issuer', name:'Studio', expiresAt:1}, joining:true, session:'radio'});

  const cancellationsBefore = cancelledOffers;
  startInvite = async () => {
    assert.equal(cancelledOffers, cancellationsBefore + 1, 'Replacing a code revokes it before Bluetooth can fail');
    throw Error('Bluetooth failed');
  };
  await render().issue('replacement');
  assert.equal(render().problem?.fix,'retry');

  const transition = {sessionAuthority: () => owner} as Parameters<typeof import('../../src/shell/nearby-link.ts').openConnection>[0];
  const {openConnection} = await import('../../src/shell/nearby-link.ts');
  const controller = new AbortController();
  const allowed = {advertise: 'granted', connect: 'granted', scan: 'granted'};
  const cancelledSearch = openConnection(transition, 'bluetooth', controller.signal);
  await Promise.resolve();
  controller.abort();
  answerPermissions(allowed);
  await cancelledSearch;
  assert.equal(openCount, 0);

  const activeSearch = openConnection(transition, 'bluetooth');
  await Promise.resolve();
  answerPermissions(allowed);
  await activeSearch;
  assert.equal(openCount, 1);
  const {openInviteConnection} = await import('../../src/shell/nearby-link.ts');
  const firstWindow = await openInviteConnection(transition,'sender',new AbortController().signal);
  assert.equal(firstWindow?.session,'radio');
  assert.ok(firstWindow?.expiresAt);
  nativePhase = 'confirm';
  assert.deepEqual(await openInviteConnection(transition,'sender',new AbortController().signal), firstWindow);
  nativePhase = 'connected';
  assert.deepEqual(await openInviteConnection(transition,'sender',new AbortController().signal), {session:'radio'});
  assert.equal(openCount, 1, 'Minting on an existing link keeps the same pairing window and session');

  const {useNearbyDirectory} = await import('../../src/shell/useNearbyDirectory.ts');
  slots.length = 0;
  effects.length = 0;
  const renderDirectory = () => { cursor = 0; return useNearbyDirectory(transition); };
  const initial = renderDirectory();
  for (const effect of effects.splice(0)) effect();
  let writes = 0;
  let completions = 0;
  const saved = await initial.act(async () => {
    if (++writes === 1) throw Error('Write failed');
  }, () => { completions++; });
  assert.equal(saved, false);
  assert.equal(completions, 0);
  assert.equal(renderDirectory().state.problem?.fix, 'retry');
  renderDirectory().again();
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(writes, 2);
  assert.equal(completions, 1);
  assert.equal(renderDirectory().state.problem, null);
} finally { metro.deregister(); }
