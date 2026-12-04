import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
import {mock} from 'node:test';

// Drive a render after each carrier event. The real hook owns the screen, errors
// and operation generation. Only the renderer and the hardware promises are replaced.
let cursor = 0;
const slots:unknown[] = [];
function useState<T>(initial:T):[T,(next:T)=>void] {
  const index = cursor++;
  if (index === slots.length) slots.push(initial);
  return [slots[index] as T, next => { slots[index] = next; }];
}
const source = (path:string) => new URL('../../src/' + path, import.meta.url).href;
const hook = source('shell/useEncounterInvite.ts');
const pending:{uri:string; reject:(error:Error)=>void}[] = [];
const scans:(()=>Promise<string>)[] = [];
const noop = () => {};
mock.module('react', {exports:{
  useState, useRef:<T,>(initial:T) => useState({current:initial})[0],
  useEffect:noop, useSyncExternalStore:(_subscribe:unknown, read:()=>unknown) => read(),
}});
mock.module(source('neighbor/encounter.ts'), {exports:{
  createEncounterInvite:async (_owner:unknown, uri:string) => ({uri}),
  cancelEncounterInvite:noop, encounterStatus:()=>null,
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
const metro = registerHooks({resolve(specifier, context, next) {
  if (context.parentURL === hook && specifier.startsWith('.')) return next(specifier + '.ts', context);
  return next(specifier, context);
}});
const {useEncounterInvite} = await import('../../src/shell/useEncounterInvite.ts');
const owner = {user:'tester', assertActive:noop};
function render() {
  cursor = 0;
  return useEncounterInvite(owner, async () => {});
}
function visible(uri:string, presenting:boolean, tab:'qr'|'tap' = 'tap') {
  assert.deepEqual(render().screen, {kind:'sender', channelKey:uri, invite:{uri}, image:'code-' + uri, tab, presenting});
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
} finally { metro.deregister(); }
