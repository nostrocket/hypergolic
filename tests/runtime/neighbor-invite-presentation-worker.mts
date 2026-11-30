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
const noop = () => {};
mock.module('react', {exports:{
  useState, useRef:<T,>(initial:T) => useState({current:initial})[0],
  useEffect:noop, useSyncExternalStore:(_subscribe:unknown, read:()=>unknown) => read(),
}});
mock.module(source('neighbor/encounter.ts'), {exports:{
  createEncounterInvite:async (_owner:unknown, uri:string) => ({uri}),
  cancelEncounterInvite:noop, encounterStatus:()=>null, parseEncounterInvite:noop,
  requestEncounterInvite:noop, subscribeEncounter:noop,
}});
mock.module(source('shell/nearby-invite-carriers.ts'), {exports:{nearbyInviteCarriers:{
  image:async (uri:string) => 'code-' + uri,
  cancel:async () => {},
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
function visible(uri:string, presenting:boolean) {
  assert.deepEqual(render().screen, {kind:'show', invite:{uri}, image:'code-' + uri, presenting});
}
const cancelled = (message:string) => Object.assign(new Error(message), {code:'ERR_CANCELED'});
try {
  await render().show('first');
  const first = render().present();
  visible('first', true);
  assert.equal(render().present(), undefined, 'A displayed active presentation cannot be armed twice');
  pending[0]!.reject(cancelled('The invitation session expired.'));
  await first;
  visible('first', false);
  assert.equal(render().error, '');

  const second = render().present();
  assert.equal(pending[1]!.uri, pending[0]!.uri, 'Expiry preserves the original invite');
  pending[1]!.reject(new Error('NFC unavailable'));
  await second;
  visible('first', false);
  assert.match(render().error, /QR code is still available/);

  const old = render().present();
  render().reset();
  await render().show('second');
  const current = render().present();
  pending[2]!.reject(new Error('Previous operation failed late'));
  await old;
  visible('second', true);
  assert.equal(render().error, '');

  pending[3]!.reject(cancelled('Invitation session cancelled.'));
  await current;
  visible('second', false);
  assert.equal(render().error, '');
} finally { metro.deregister(); }
