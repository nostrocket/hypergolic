import test from 'node:test';
import assert from 'node:assert/strict';
import {createHomeArtwork} from './home-artwork.ts';

test('Home measures actual rows, permits only local preloading and stops offscreen work on scroll', t => {
  t.mock.timers.enable({apis:['setTimeout']});
  const grid = createHomeArtwork();
  const keys = Array.from({length:64},(_,index)=>String(index));
  const count = (mode:string) => keys.filter(key=>grid.priority(key)===mode).length;
  // Initial render may reuse memory but must not fan out to disk or the network.
  assert.equal(count('resident'),64);
  assert.equal(grid.priority('63',false),'hidden');
  grid.grid(14);
  for (const [i,key] of keys.entries()) grid.measure(key,12+Math.floor(i/3)*120);
  grid.viewport(0,245);
  assert.equal(count('visible'),6);
  assert.equal(count('local'),0);
  t.mock.timers.tick(150);
  assert.equal(count('local'),3);
  grid.viewport(86,245);
  assert.equal(grid.priority('0'),'hidden');
  assert.equal(grid.priority('6'),'visible');
  assert.equal(count('local'),0);
  grid.resize(234);
  assert.equal(grid.priority('0'),'hidden');
  assert.equal(grid.priority('6'),'visible');
  grid.viewport(400,245);
  t.mock.timers.tick(150);
  assert.equal(count('local'),3);
  // Large text now fits only two cells per row.
  for (const [i,key] of keys.entries()) grid.measure(key,12+Math.floor(i/2)*144);
  grid.viewport(0,245);
  t.mock.timers.tick(150);
  assert.equal(count('visible'),4);
  assert.equal(count('local'),2);
  grid.remove('4');
  grid.remove('5');
  t.mock.timers.tick(150);
  assert.equal(grid.priority('6'),'local');
  grid.dispose();
});

test('Home clears idle work when leaving the grid',t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const grid=createHomeArtwork();
  let updates=0;
  const stop=grid.subscribe(()=>updates++);
  grid.viewport(0,90);
  grid.measure('next',104);
  assert.ok(updates>0);
  stop();
  const before=updates;
  grid.dispose();
  t.mock.timers.tick(1000);
  assert.equal(updates,before);
});
