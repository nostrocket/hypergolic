import {createHash, randomBytes, webcrypto} from 'node:crypto';
import {mock} from 'node:test';
import {parentPort, workerData} from 'node:worker_threads';
import {createNeighborCatalog} from '../../../src/neighbor/catalog.ts';
import {openCatalogStorage} from '../../../src/neighbor/catalog-storage.ts';
import {DiskSQLite, registration} from '../../../tests/storage/harness.ts';

const {identity, peer, session, platform} = workerData;
const disk = new DiskSQLite();
const random = () => randomBytes(32).toString('hex');
const catalog = createNeighborCatalog(await openCatalogStorage(disk, platform, random),
  async text => createHash('sha256').update(text).digest('hex'), random);
const owner = registration();
const wires:string[] = [];
const listeners = new Map<string, (value:unknown)=>void>();
let state = {phase:'idle', transport:'bluetooth', peerKey:peer, session, code:''};
const native = {
  addListener(name:string, listener:(value:unknown)=>void) {
    listeners.set(name, listener);
    return {remove() { listeners.delete(name); }};
  },
  neighborIdentityFingerprint:async () => identity,
  neighborStatus:async () => state,
  sendNeighborControl:async (target:string, raw:string) => {
    if (target !== session) throw Error('Wrong native session');
    wires.push(raw);
  },
};
const noop = () => {};
const source = (name:string) => new URL('../../../src/neighbor/' + name + '.ts', import.meta.url).href;
mock.module('expo', {exports:{requireNativeModule:() => native}});
mock.module('react-native', {exports:{Platform:{OS:platform, Version:34}}});
mock.module('expo-crypto', {exports:{getRandomValues:webcrypto.getRandomValues.bind(webcrypto),
  CryptoDigestAlgorithm:{SHA256:'SHA256'}, async digestStringAsync(algorithm:string, input:string) {
    if (algorithm !== 'SHA256' || !input.startsWith('["hypergolic-encounter-ticket-v1",')) throw Error('Unexpected digest input');
    return createHash('sha256').update(input).digest('hex');
  }}});
mock.module(source('catalog-native'), {exports:{getNeighborCatalog:async () => catalog}});
// These services do not participate in invitation delivery or room membership.
mock.module(source('publication-routes'), {exports:{refreshDestinations:noop}});
mock.module(source('peer-content'), {exports:{receivePeerContent:async () => false, closePeerContent:noop}});
mock.module(source('update-runtime'), {exports:{
  incomingNeighborUpdate:noop, notifyUpdateAvailability:noop, observePublishedUpdates:noop,
  offerNeighborUpdates:noop, retireUpdatePeer:noop,
}});
const {beginNeighborPair, refreshNearbyConnections} = await import('../../../src/neighbor/link-service.ts');
const {createEncounterInvite, requestEncounterInvite, cancelEncounterInvite, encounterStatus} =
  await import('../../../src/neighbor/encounter.ts');
beginNeighborPair({sessionAuthority:() => owner, subscribe:() => noop} as Parameters<typeof beginNeighborPair>[0]);

async function command(action:string, value:unknown) {
  switch (action) {
    case 'issue': {
      if (typeof value !== 'string') throw Error('Expected room name');
      await catalog.createManaged(owner, value, false);
      const room = (await catalog.management(owner)).rooms.find(row => row.name === value)!;
      return (await createEncounterInvite(owner, room.channelKey)).uri;
    }
    case 'scan':
      if (typeof value !== 'string') throw Error('Expected invite URI');
      return requestEncounterInvite(owner, value);
    case 'connect':
      state = {...state, phase:'connected'};
      listeners.get('onNeighborState')!(state);
      return;
    case 'packet':
      listeners.get('onNeighborPacket')!({session, packet:value});
      return;
    case 'snapshot': {
      const directory = await catalog.management(owner);
      const status = encounterStatus(owner.user);
      return {wires:wires.splice(0), phase:status?.phase, ticketToken:status?.ticketToken,
        invitations:directory.invitations, rooms:directory.rooms};
    }
    case 'decide': {
      const [ticket] = (await catalog.management(owner)).invitations;
      if (value) await catalog.acceptInvite(owner, peer, ticket.token);
      else await catalog.declineInvite(owner, peer, ticket.token);
      return refreshNearbyConnections(owner);
    }
    case 'finish':
      cancelEncounterInvite(owner);
      await catalog.close();
      disk.cleanup();
      return;
    default: throw Error('Unknown endpoint action');
  }
}
parentPort!.on('message', async ([action, value]) => {
  try { parentPort!.postMessage({result:await command(action, value)}); }
  catch (error) { parentPort!.postMessage({error:String(error)}); }
});
