import assert from 'node:assert/strict';
import test from 'node:test';
import {backPage, classifyLinkDetail, encounterProblem, connectionLine, formatBytes, formatCountdown, hubPage, inviteOutcome, leaveBody, livePage,
  phoneName, phoneStatus, roomSubtitle, type Directory, type Phone, type Room} from './nearby-model.ts';

const key = 'ab12' + '0'.repeat(60);
const room = (patch: Partial<Room> = {}): Room => ({channelKey: 'c', wireKey: 'w', name: 'Sitges', share: false, get: false,
  autoAccept: false, carriers: [], reachable: 0, invited: [], ...patch});
const phone = (patch: Partial<Phone> = {}): Phone => ({peerKey: key, name: 'Ana', nickname: 'Ana', session: undefined, link: undefined, ...patch});
const link = {phase: 'connected', transport: 'fips', session: 's1', code: '', detail: ''} as const;

test('the connection line names the phone and how it is reached, or says nothing is connected', () => {
  assert.equal(connectionLine(null, []), 'Not connected');
  assert.equal(connectionLine({...link, phase: 'idle'}, []), 'Not connected');
  assert.equal(connectionLine({...link, phase: 'confirm'}, []), 'Connecting…');
  assert.equal(connectionLine(link, [phone({session: 's1'})]), 'Connected to Ana · FIPS over Bluetooth');
  assert.equal(connectionLine({...link, transport: 'bluetooth'}, [phone({session: 's1'})]), 'Connected to Ana · Bluetooth');
  assert.equal(connectionLine(link, []), 'Connected to a nearby phone · FIPS over Bluetooth');
});

test('phones without a chosen name are told apart by a key suffix', () => {
  assert.equal(phoneName({name: 'Nearby phone', peerKey: key}), 'Nearby phone AB12');
  assert.equal(phoneName({name: 'Ana', peerKey: key}), 'Ana');
  assert.equal(phoneStatus(phone({session: 's'})), 'Connected now');
  assert.equal(phoneStatus(phone()), 'Not nearby');
});

test('neighborhood rows count this phone as a member and show only who is reachable', () => {
  assert.equal(roomSubtitle(room()), '1 member');
  assert.equal(roomSubtitle(room({carriers: ['a', 'b']})), '3 members');
  assert.equal(roomSubtitle(room({carriers: ['a', 'b'], reachable: 1})), '3 members · 1 nearby');
});

test('leave copy states real counts and omits them when storage cannot be read', () => {
  assert.match(leaveBody({events: 1, fileBytes: 0}), /^Deletes 1 event and 0 B of files from this phone\./);
  assert.match(leaveBody({events: 12, fileBytes: 3.5 * 1024 * 1024}), /^Deletes 12 events and 3\.5 MB of files from this phone\. Other members keep their copies\./);
  assert.doesNotMatch(leaveBody(undefined), /\d/);
  assert.match(leaveBody(undefined), /You’ll need a new invite to rejoin\.$/);
  assert.equal(formatBytes(1536), '1.5 KB');
});

test('the invite countdown never goes negative and rounds partial seconds up', () => {
  assert.equal(formatCountdown(15 * 60_000), '15:00');
  assert.equal(formatCountdown(61_001), '1:02');
  assert.equal(formatCountdown(999), '0:01');
  assert.equal(formatCountdown(-5), '0:00');
});

test('a sender reads the outcome from the neighborhood, not from delivery', () => {
  assert.equal(inviteOutcome(undefined, key), 'delivered');
  assert.equal(inviteOutcome(room(), undefined), 'delivered');
  assert.equal(inviteOutcome(room({invited: [key]}), key), 'delivered');
  assert.equal(inviteOutcome(room({carriers: [key]}), key), 'joined');
  assert.equal(inviteOutcome(room({invited: []}), key), 'declined');
});

test('pages for a removed neighborhood or phone fall back to the hub; search backs out to connect', () => {
  const directory = {rooms: [room()], peers: [phone()]} as unknown as Directory;
  assert.deepEqual(livePage({name: 'neighborhood', channelKey: 'c'}, directory), {name: 'neighborhood', channelKey: 'c'});
  assert.deepEqual(livePage({name: 'neighborhood', channelKey: 'gone'}, directory), hubPage);
  assert.deepEqual(livePage({name: 'phone', peerKey: 'gone'}, directory), hubPage);
  assert.deepEqual(livePage({name: 'phone', peerKey: key}, null), {name: 'phone', peerKey: key});
  assert.deepEqual(backPage({name: 'search', mode: 'fips'}), {name: 'connect'});
  assert.deepEqual(backPage({name: 'connect'}), hubPage);
});

test('native detail text becomes a cause with a fix, and quiet states raise nothing', () => {
  assert.equal(classifyLinkDetail(''), null);
  assert.equal(classifyLinkDetail('Looking for a nearby phone.'), null);
  assert.deepEqual(classifyLinkDetail('Bluetooth is unavailable. Check the iPhone’s Bluetooth settings.'), {message: 'Bluetooth is off.', fix: 'bluetooth', label: 'Turn on'});
  assert.equal(classifyLinkDetail('Bluetooth pairing expired.')?.fix, 'retry');
});

test('each side turns a dead invitation into the fix that suits it', () => {
  assert.equal(encounterProblem('sender', 'showing'), null);
  assert.equal(encounterProblem('sender', 'consumed'), null);
  assert.deepEqual(encounterProblem('sender', 'expired'), {message: 'This code expired.', fix: 'newcode', label: 'New code'});
  assert.equal(encounterProblem('receiver', 'expired')?.message, 'This invite has expired. Ask them for a new code.');
  assert.equal(encounterProblem('receiver', 'expired')?.label, 'Scan again');
  assert.equal(encounterProblem('receiver', 'received'), null);
  for (const phase of ['mismatch', 'rejected', 'unconfirmed']) assert.equal(encounterProblem('receiver', phase)?.fix, 'scan');
});
