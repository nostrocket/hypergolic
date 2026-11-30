import {useEffect, useState} from 'react';
import {StyleSheet, Text, View} from 'react-native';
import {Image} from 'expo-image';
import type {NeighborOwner} from '../neighbor/catalog-types';
import {nearbyInviteCarriers as carriers} from './nearby-invite-carriers';
import {useEncounterInvite} from './useEncounterInvite';
import {SettingsPrimary} from './SettingsRoom';
import {ShellPressable} from './ShellPressable';
import {useShellStyles, type ShellFonts, type ShellPalette} from './theme';

type Room = {channelKey: string; name: string};
type Flow = ReturnType<typeof useEncounterInvite>;
type Nfc = {read: boolean; present: boolean};
const terminalMessages = {
  consumed: 'Invitation delivered. The other person can now join or decline.',
  received: 'Invitation received. Choose Join or Decline below.',
  expired: 'This invitation expired. Ask for a new code.',
  mismatch: 'This code is from a different phone. Disconnect and pair with the inviting phone.',
  unconfirmed: 'Couldn’t confirm delivery over Bluetooth. Check Invitations below before scanning again.',
  rejected: 'This invitation is no longer available. Ask for a new code.',
};

function Action({label, id, onPress}: {label: string; id: string; onPress(): void}) {
  const {styles} = useShellStyles(createStyles);
  return <ShellPressable testID={id} accessibilityRole="button" accessibilityLabel={label} onPress={onPress} style={styles.action}>
    <Text style={styles.actionLabel}>{label}</Text>
  </ShellPressable>;
}

function DisplayInvite({screen, canPresent, present}: {
  screen: Extract<Flow['screen'], {kind: 'show'}>; canPresent: boolean; present(): void;
}) {
  const {styles} = useShellStyles(createStyles);
  const expiry = new Date(screen.invite.expiresAt).toLocaleTimeString(undefined, {hour: '2-digit', minute: '2-digit'});
  return <>
    <Text accessibilityRole="header" style={styles.title}>{screen.invite.name}</Text>
    <Image accessible accessibilityLabel="Nearby invitation QR code" testID="nearby-invite-qr"
      source={{uri: screen.image}} cachePolicy="none" contentFit="contain" style={styles.code}/>
    <Text style={styles.detail}>Scan from Settings → Nearby. This one-use code expires at {expiry}.</Text>
    {canPresent && !screen.presenting && <Action label="Share this invite by NFC" id="nearby-present-invite" onPress={present}/>}
    {screen.presenting && <Text testID="nearby-nfc-presenting" accessibilityLiveRegion="polite" style={styles.detail}>
      Hold the phones together while the other person reads the NFC invite.
    </Text>}
  </>;
}

function InviteContent({flow, rooms, nfc}: {flow: Flow; rooms: readonly Room[]; nfc: Nfc}) {
  const {styles} = useShellStyles(createStyles);
  const {screen} = flow;
  switch (screen.kind) {
    case 'home': return <>
      <SettingsPrimary label="Show QR invite" testID="nearby-show-invite" onPress={flow.chooseRoom}/>
      <View style={styles.actions}>
        <Action label="Scan QR invite" id="nearby-scan-invite" onPress={() => void flow.read('scan')}/>
        {nfc.read && <Action label="Read NFC invite" id="nearby-read-invite" onPress={() => void flow.read('tap')}/>}
      </View>
    </>;
    case 'rooms': return <>
      <Text accessibilityRole="header" style={styles.title}>Choose a neighborhood</Text>
      {rooms.length === 0 && <Text style={styles.detail}>Create a neighborhood below to invite someone.</Text>}
      {rooms.map((room, index) => <Action key={room.channelKey} label={room.name} id={'nearby-invite-room-' + index}
        onPress={() => void flow.show(room.channelKey)}/>)}
    </>;
    case 'show': return <DisplayInvite screen={screen} canPresent={nfc.present} present={() => void flow.present()}/>;
    case 'review': return <>
      <Text accessibilityRole="header" testID="nearby-invite-name" style={styles.title}>{screen.invite.name}</Text>
      <Text style={styles.detail}>Inviting phone · {screen.invite.issuer.slice(0, 8)}</Text>
      <SettingsPrimary label="Continue with Bluetooth" testID="nearby-invite-continue" onPress={() => void flow.proceed(screen.invite)}/>
    </>;
    case 'working': return <Text style={styles.detail}>Opening invitation…</Text>;
    case 'waiting': return <Text accessibilityLiveRegion="polite" style={styles.detail}>
      {flow.status?.phase === 'requested' ? 'Waiting for the inviting phone to confirm the invitation.' : 'Waiting for the inviting phone. Confirm the matching code if prompted.'}
    </Text>;
  }
}

export function NeighborEncounterInvites({owner, rooms, connect}: {
  owner: NeighborOwner; rooms: readonly Room[]; connect(): Promise<void>;
}) {
  const {styles} = useShellStyles(createStyles);
  const [nfc] = useState(() => ({read: carriers.canReadTag(), present: carriers.canPresentTag()}));
  const flow = useEncounterInvite(owner, connect);
  const phase = flow.status?.phase;
  const terminal = phase && phase in terminalMessages ? terminalMessages[phase as keyof typeof terminalMessages] : '';
  useEffect(() => {
    if (terminal) void carriers.cancel().catch(() => {});
  }, [terminal]);
  if (terminal) return <View style={styles.group}>
    <Text accessibilityLiveRegion="polite" testID="nearby-invite-result" style={styles.title}>{terminal}</Text>
    <Action label="Done" id="nearby-invite-done" onPress={flow.reset}/>
  </View>;
  return <View style={styles.group} testID="nearby-encounter">
    {!!flow.error && <Text accessibilityLiveRegion="polite" style={styles.detail}>{flow.error}</Text>}
    <InviteContent flow={flow} rooms={rooms} nfc={nfc}/>
    {flow.screen.kind !== 'home' && <Action label={flow.screen.kind === 'show' ? 'Close invite' : 'Cancel'}
      id="nearby-invite-cancel" onPress={flow.reset}/>}
  </View>;
}

const createStyles = (c: ShellPalette, f: ShellFonts) => StyleSheet.create({
  group: {gap: 6}, actions: {flexDirection: 'row', flexWrap: 'wrap', gap: 16},
  action: {minHeight: 44, justifyContent: 'center'},
  actionLabel: {fontFamily: f.medium, color: c.accent, fontSize: 15},
  title: {fontFamily: f.strong, color: c.text, fontSize: 18},
  detail: {fontFamily: f.body, color: c.muted, fontSize: 14, lineHeight: 20},
  code: {alignSelf: 'center', width: '100%', maxWidth: 280, aspectRatio: 1},
});
