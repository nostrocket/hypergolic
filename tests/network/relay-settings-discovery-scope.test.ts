import test from 'node:test';
import assert from 'node:assert/strict';
import {discoveryRelayScope, usesDiscoveryRelayScope} from '../../src/network/discovery-scope.ts';

const networkRelays = ['wss://network.example.org'];
const lookupRelays = ['wss://lookup.example.org'];
const previous = {networkRelays,lookupRelays};
const next = {networkRelays,lookupRelays:[...lookupRelays,'wss://new.example.org']};

test('only bundled Discover observes the relay setting revision', () => {
  assert.equal(usesDiscoveryRelayScope({source:'bundled',appId:'napplet-discovery'}),true);
  assert.equal(usesDiscoveryRelayScope({source:'published',appId:'napplet-discovery'}),false);
  assert.equal(usesDiscoveryRelayScope({source:'bundled',appId:'nap-support'}),false);
});

test('the relay scope publishes only a stable revision and can safely remove a subscriber', t => {
  const revision = discoveryRelayScope.getSnapshot();
  const removeFailure = discoveryRelayScope.subscribe(()=>{throw Error('render failed');});
  t.after(removeFailure);
  const revisions:number[]=[];
  const remove = discoveryRelayScope.subscribe(()=>revisions.push(discoveryRelayScope.getSnapshot()));
  t.after(remove);
  discoveryRelayScope.settingsChanged(previous,{networkRelays:[...networkRelays],lookupRelays:[...lookupRelays]});
  assert.equal(discoveryRelayScope.getSnapshot(),revision);
  discoveryRelayScope.settingsChanged(previous,next);
  assert.deepEqual(revisions,[revision+1]);
  remove();
  discoveryRelayScope.settingsChanged(next,previous);
  assert.deepEqual(revisions,[revision+1]);
  assert.equal(discoveryRelayScope.getSnapshot(),revision+2);
});
