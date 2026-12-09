import {useState} from 'react';
import {StyleSheet, Text, View} from 'react-native';
import {neighborLink, type NeighborLinkState} from '../neighbor/native';
import {connectionLine, formatBytes, memberCount, phoneName, phoneStatus, roomSubtitle, type Directory, type Failure, type Phone,
  type Room, type Usage} from './nearby-model';
import {StatusCard} from './NearbyConnect';
import {Button, Group, Heading, Notice, Row, SwitchRow} from './NearbyUi';
import {SettingsField} from './SettingsRoom';
import {useShellStyles, type ShellFonts, type ShellPalette} from './theme';
import type {Act} from './useNearbyDirectory';

type Fixer = (value: Failure) => void;

export function HubPage({directory, link, supported, nearbyEnabled, open, invite, join, create, waiting, turnOn, turnOff}: {
  directory: Directory; link: NeighborLinkState | null; supported: string | null; nearbyEnabled: boolean;
  open: {room(channelKey: string): void; phone(peerKey: string): void; connect(): void; updates(): void};
  invite(): void; join(): void; create(): void; waiting(token: string): void; turnOn(): void; turnOff(): void;
}) {
  const {styles} = useShellStyles(createStyles);
  const phones = directory.peers;
  return <>
    <StatusCard testID="nearby-status" on={nearbyEnabled} title={nearbyEnabled ? 'Nearby is on' : 'Nearby is off'}
      line={supported ?? connectionLine(link, phones)} />
    {!supported && <>
      <Button testID="nearby-invite" kind="primary" label="Invite someone" onPress={invite} />
      <Button testID="nearby-join-code" label="Join with a code" onPress={join} />
      <Text style={styles.helper}>Invite with a QR code or by tapping phones. Works without internet.</Text>
    </>}
    {directory.invitations.length > 0 && <>
      <Heading>Invitations</Heading>
      <Group>{directory.invitations.map(ticket => <Row key={ticket.token} testID={`nearby-waiting-${ticket.token.slice(0, 6)}`}
        title={`Join ${ticket.name}?`} detail={`${ticket.peerName} invited you`} onPress={() => waiting(ticket.token)} />)}</Group>
    </>}
    <Heading>Neighborhoods</Heading>
    {directory.rooms.length === 0 && <Text style={styles.helper}>No saved neighborhoods.</Text>}
    <Group>
      {directory.rooms.map(room => <Row key={room.channelKey} testID={`nearby-room-${room.channelKey.slice(0, 6)}`} title={room.name}
        detail={roomSubtitle(room)} onPress={() => open.room(room.channelKey)} />)}
      <Row testID="nearby-new" title="+ New neighborhood" tone="accent" chevron={false} onPress={create} />
    </Group>
    <Heading>Phones</Heading>
    {phones.length === 0 ? <Text style={styles.helper}>Phones you connect with are saved here.</Text>
      : <Group>{phones.map(phone => <Row key={phone.peerKey} testID={`nearby-phone-${phone.peerKey.slice(0, 6)}`} title={phoneName(phone)}
        detail={phoneStatus(phone)} onPress={() => open.phone(phone.peerKey)} />)}</Group>}
    <Heading>Options</Heading>
    <Group>
      <Row testID="nearby-how-connect" title="How phones connect" onPress={open.connect} />
      <Row testID="nearby-updates" title="Napplet updates" detail="For the open Nearby neighborhood" onPress={open.updates} />
      {nearbyEnabled
        ? <Row testID="nearby-turn-off" title="Turn off Nearby" tone="danger" chevron={false} onPress={turnOff} />
        : <Row testID="nearby-turn-on" title="Turn on Nearby" tone="accent" chevron={false} onPress={turnOn} />}
    </Group>
  </>;
}

export function NeighborhoodPage({room, directory, usage, act, busy, problem, fix, invite, leave}: {
  room: Room; directory: Directory; usage: Usage | null; act: Act; busy: boolean; problem: Failure | null; fix: Fixer;
  invite(): void; leave(): void;
}) {
  const {styles} = useShellStyles(createStyles);
  const stored = usage?.[room.channelKey];
  const members = room.carriers.flatMap(key => directory.peers.find(peer => peer.peerKey === key) ?? []);
  return <>
    <Notice problem={problem} fix={fix} />
    <Text style={styles.helper}>{roomSubtitle(room)}</Text>
    <Heading>Members</Heading>
    <Group>
      <View style={styles.member}><Text style={styles.memberName}>You</Text><Text style={styles.helper}>This phone</Text></View>
      {members.map(phone => <View key={phone.peerKey} style={styles.member}>
        <Text style={styles.memberName}>{phoneName(phone)}</Text><Text style={styles.helper}>{phoneStatus(phone)}</Text></View>)}
      {room.invited.map(key => <View key={key} style={styles.member}>
        <Text style={styles.memberName}>{phoneName(directory.peers.find(peer => peer.peerKey === key) ?? {name: 'Nearby phone', peerKey: key})}</Text>
        <Text style={styles.helper}>Invitation pending</Text></View>)}
    </Group>
    {memberCount(room) === 1 && <Text style={styles.helper}>Only you so far.</Text>}
    <Button testID="nearby-room-invite" kind="primary" label="Invite someone" onPress={invite} />
    <Heading>{`In ${room.name}`}</Heading>
    <Group>
      <SwitchRow title="Send napplet updates" value={room.share} disabled={busy} testID="nearby-room-share"
        onChange={enabled => void act((catalog, owner) => catalog.updates.setChoice(owner, room.channelKey, 'share', enabled))} />
      <SwitchRow title="Receive napplet updates" value={room.get} disabled={busy} testID="nearby-room-get"
        onChange={enabled => void act((catalog, owner) => catalog.updates.setChoice(owner, room.channelKey, 'get', enabled))} />
    </Group>
    {stored && <Text testID="nearby-room-storage" style={styles.helper}>
      On this phone: {stored.events} {stored.events === 1 ? 'event' : 'events'} · {formatBytes(stored.fileBytes)}
    </Text>}
    <Button testID="nearby-room-leave" kind="warn" label={`Leave ${room.name}`} onPress={leave} />
  </>;
}

export function PhonePage({phone, act, busy, problem, fix, forget}: {
  phone: Phone; act: Act; busy: boolean; problem: Failure | null; fix: Fixer; forget(): void;
}) {
  const {styles} = useShellStyles(createStyles);
  const [draft, setDraft] = useState<string | null>(null);
  const name = draft ?? phone.nickname;
  async function save() { if (await act((catalog, owner) => catalog.renamePeer(owner, phone.peerKey, name.trim() || null))) setDraft(null); }
  return <>
    <Notice problem={problem} fix={fix} />
    <Text testID="nearby-phone-status" style={styles.helper}>
      {phone.session ? 'Connected now.' : 'Not nearby right now. It will sync next time you’re nearby.'}
    </Text>
    <Heading>Name on this phone</Heading>
    <SettingsField value={name} onChangeText={setDraft} maxLength={128} accessibilityLabel="Name on this phone" placeholder={phoneName({name: 'Nearby phone', peerKey: phone.peerKey})} />
    <Button testID="nearby-phone-save" label="Save name" disabled={busy || name.trim() === phone.nickname} onPress={() => void save()} />
    {phone.session && <Button label="Disconnect" disabled={busy} onPress={() => void act(() => neighborLink.closeSession(phone.session!))} />}
    <Button testID="nearby-phone-forget" kind="warn" label="Forget this phone" onPress={forget} />
  </>;
}

export function UpdatesPage({directory, act, busy, problem, fix}: {directory: Directory; act: Act; busy: boolean; problem: Failure | null; fix: Fixer}) {
  const {styles} = useShellStyles(createStyles);
  const choice = directory.nearbyChoice, off = !directory.nearbyEnabled;
  return <>
    <Notice problem={problem} fix={fix} />
    <Text style={styles.helper}>These apply to the open Nearby neighborhood, which includes every Hypergolic phone in range. Each neighborhood has its own choices on its page.</Text>
    <Group>
      <SwitchRow title="Send napplet updates" value={choice.share} disabled={busy || off} testID="nearby-share"
        onChange={enabled => void act((catalog, owner) => catalog.updates.setChoice(owner, choice.channelKey, 'share', enabled))} />
      <SwitchRow title="Receive napplet updates" value={choice.get} disabled={busy || off} testID="nearby-get"
        onChange={enabled => void act((catalog, owner) => catalog.updates.setChoice(owner, choice.channelKey, 'get', enabled))} />
    </Group>
    {off && <Text style={styles.helper}>Turn on Nearby to change these.</Text>}
  </>;
}

const createStyles = (c: ShellPalette, f: ShellFonts) => StyleSheet.create({
  helper: {fontFamily: f.body, color: c.muted, fontSize: 14, lineHeight: 20},
  member: {minHeight: 52, paddingVertical: 8, justifyContent: 'center', gap: 1},
  memberName: {fontFamily: f.medium, color: c.text, fontSize: 17},
});
