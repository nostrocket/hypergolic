import assert from 'node:assert/strict';
import test from 'node:test';
import {backPage, classifyLinkDetail, endedInviteLink, observeNearbyLink, receiverView, confirmCopy, pageTitle, encounterProblem, otherPhone, senderView, connectionLine, formatBytes, formatCountdown, hubPage, inviteOutcome, leaveBody, livePage,
  phoneName, phoneStatus, receivedEncounterTicket, roomSubtitle, type Directory, type Phone, type Room} from './nearby-model.ts';

const key = 'ab12' + '0'.repeat(60);
const room = (patch: Partial<Room> = {}): Room => ({channelKey: 'c', wireKey: 'w', name: 'Sitges', share: false, get: false,
  autoAccept: false, carriers: [], reachable: 0, invited: [], ...patch});
const phone = (patch: Partial<Phone> = {}): Phone => ({peerKey: key, name: 'Ana', nickname: 'Ana', session: undefined, link: undefined, ...patch});
const link = {phase: 'connected', transport: 'fips', session: 's1', code: '', detail: ''} as const;

test('an authenticated encounter selects only its exact pending ticket', () => {
  const stale = {peerKey: key, token: 'old', name: 'Sitges', peerName: 'Ana'};
  const current = {...stale, token: 'current'};
  const other = {...current, peerKey: 'other'};
  const directory = {invitations: [stale, other, current]} as Directory;
  const received = {role: 'receiver', phase: 'received', ticketToken: current.token} as const;

  assert.equal(receivedEncounterTicket(directory, received, key), current);
  assert.equal(receivedEncounterTicket(directory, {...received, phase: 'requested'}, key), undefined);
  assert.equal(receivedEncounterTicket(directory, {role: 'receiver', phase: 'received'}, key), undefined);
  assert.equal(receivedEncounterTicket({...directory, invitations: [stale, other]}, received, key), undefined);
});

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
  assert.deepEqual(classifyLinkDetail('Bluetooth is off.'), {message: 'Bluetooth is off.', fix: 'bluetooth', label: 'Turn on'});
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

const idle = {phase: 'idle', session: '', code: '', detail: ''} as const;
test('the sender screen moves from waiting to scanned to delivered, then reads the other phone’s decision', () => {
  const base = {session: 's', invite: {expiresAt: 10_000}, status: null, link: idle, room: room({invited: [key]}), directory: {rooms: [], peers: [phone()]} as unknown as Directory,
    now: 0, flowProblem: null};
  const waiting = senderView(base);
  assert.deepEqual([waiting.confirming, waiting.delivered, waiting.remaining, waiting.last], [false, false, 10_000, 'They join']);
  const confirming = senderView({...base, link: {...idle, phase: 'confirm', session: 's', code: '123456', peerKey: key}});
  assert.deepEqual([confirming.confirming, confirming.them], [true, 'Ana']);
  const delivered = senderView({...base, status: {phase: 'consumed', peerKey: key}});
  assert.equal(delivered.last, 'Delivered. They can join or decline');
  assert.equal(senderView({...base, status: {phase: 'consumed', peerKey: key}, room: room({carriers: [key]})}).last, 'Ana joined');
  assert.equal(senderView({...base, status: {phase: 'consumed', peerKey: key}, room: room()}).last, 'Ana declined');
  assert.equal(senderView({...base, now: 10_000}).problem?.fix, 'newcode');
  assert.equal(senderView({...base, now: 10_000, status: {phase: 'consumed', peerKey: key}}).problem, null);
  assert.equal(senderView({...base, now: 10_000, link: {...link, session:'s'}}).problem?.fix, 'newcode');
  assert.equal(senderView({...base, link: {...idle, phase:'connecting', session:'s'}}).confirming, false);
  assert.equal(senderView({...base, link: {...idle, phase:'confirm', session:'other', code:'654321'}}).confirming, false);
});

test('a native stop belongs only to the invitation that opened that session', () => {
  const waiting = {...idle, phase:'inviting', session:'first'} as const;
  const stopped = observeNearbyLink(waiting, {...idle, detail:'Turn on Bluetooth to pair a phone.'});
  assert.equal(endedInviteLink(stopped, 'first', 'sender')?.fix, 'bluetooth');
  assert.equal(receiverView(stopped,'first','waiting').canJoin, true);
  assert.equal(receiverView(stopped,'first','received').ended, null);
  assert.equal(receiverView(stopped,'first','mismatch').canJoin, false);
  assert.equal(endedInviteLink(stopped, 'replacement', 'receiver'), null);
  assert.equal(endedInviteLink(observeNearbyLink(stopped,{...idle,detail:'A different failure'}), 'first', 'sender'), null);
  assert.equal(endedInviteLink(idle, 'first', 'sender'), null);
  const ended = observeNearbyLink(waiting, idle);
  assert.equal(endedInviteLink(ended, 'first', 'sender')?.fix, 'newcode');
  assert.equal(endedInviteLink(ended, 'first', 'receiver')?.fix, 'scan');
  assert.equal(classifyLinkDetail('Allow Hypergolic to use Bluetooth in Settings.')?.fix, 'settings');
});

test('unknown phones are named by key and confirmation copy names the verb and the object', () => {
  assert.equal(otherPhone(null, undefined), 'the other phone');
  assert.equal(otherPhone(null, key), 'Nearby phone AB12');
  const directory = {rooms: [room()], peers: [phone()]} as unknown as Directory;
  assert.deepEqual(confirmCopy({kind: 'leave', channelKey: 'c'}, directory, {c: {events: 2, fileBytes: 1024}}),
    {title: 'Leave Sitges?', body: leaveBody({events: 2, fileBytes: 1024}), confirm: 'Leave and delete'});
  assert.equal(confirmCopy({kind: 'leave', channelKey: 'c'}, directory, null).body, leaveBody(undefined));
  assert.equal(confirmCopy({kind: 'forget', peerKey: key}, directory, null).title, 'Forget Ana?');
  assert.equal(confirmCopy({kind: 'off'}, directory, null).confirm, 'Turn off and delete');
});

test('page titles follow the neighborhood or phone being shown', () => {
  const directory = {rooms: [room()], peers: [phone()]} as unknown as Directory;
  assert.equal(pageTitle(hubPage, directory), 'Nearby');
  assert.equal(pageTitle({name: 'neighborhood', channelKey: 'c'}, directory), 'Sitges');
  assert.equal(pageTitle({name: 'phone', peerKey: key}, directory), 'Ana');
  assert.equal(pageTitle({name: 'phone', peerKey: key}, null), 'Phone');
  assert.equal(pageTitle({name: 'search', mode: 'fips'}, null), 'FIPS over Bluetooth');
  assert.equal(pageTitle({name: 'connect'}, null), 'How phones connect');
});
