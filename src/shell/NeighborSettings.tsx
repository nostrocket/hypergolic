import {useEffect, useState} from 'react';
import {PermissionsAndroid, Platform, StyleSheet, Text} from 'react-native';
import {beginNeighborPair} from '../neighbor/broker';
import {neighborLink, type NeighborLinkState} from '../neighbor/native';
import {useIdentityOwner} from './IdentityOwnerContext';
import {SettingsField, SettingsPrimary} from './SettingsRoom';
import {useShellStyles, type ShellPalette, type ShellFonts} from './theme';

async function allowBluetooth() {
  if (Platform.OS !== 'android') return true;
  if (Number(Platform.Version) < 31) return false;
  const {BLUETOOTH_ADVERTISE, BLUETOOTH_CONNECT} = PermissionsAndroid.PERMISSIONS;
  const results = await PermissionsAndroid.requestMultiple([BLUETOOTH_ADVERTISE, BLUETOOTH_CONNECT]);
  return Object.values(results).every(result => result === PermissionsAndroid.RESULTS.GRANTED);
}

export function NeighborSettings() {
  const {transition} = useIdentityOwner();
  const {styles} = useShellStyles(createStyles);
  const [state, setState] = useState<NeighborLinkState | null>(null);
  const [invite, setInvite] = useState('');
  const [failure, setFailure] = useState('');
  useEffect(() => {
    let live = true;
    const observe = (next: NeighborLinkState) => {
      if (!live) return;
      setState(next);
      if (next.phase !== 'idle' && next.phase !== 'inviting') setInvite('');
    };
    const stop = neighborLink.observeState(observe);
    void neighborLink.status().then(observe).catch(() => { if (live) setFailure('Local pairing is unavailable.'); });
    return () => { live = false; stop(); };
  }, []);
  async function complete(action: Promise<void>) {
    setFailure('');
    try { await action; } catch { setFailure('The connection changed. Start pairing again on both phones.'); }
  }
  const hosting = Platform.OS === 'android';
  const idle = state?.phase === 'idle';
  async function pairBluetooth() {
    setFailure('');
    setInvite('');
    try {
      if (!await allowBluetooth()) {
        setFailure('Bluetooth pairing requires Android 12 or later and Nearby devices permission.');
        return;
      }
      beginNeighborPair(transition);
      await neighborLink.bluetooth();
    } catch {
      setFailure('Could not start Bluetooth pairing. Check Bluetooth is on and try again.');
    }
  }
  async function pair() {
    setFailure('');
    try {
      beginNeighborPair(transition);
      if (hosting) setInvite(await neighborLink.host());
      else await neighborLink.join(invite);
    } catch {
      setFailure('Pairing did not complete. Check both phones are on the same Wi-Fi and try again.');
    }
  }
  return <>
    <Text accessibilityRole="header" style={styles.title}>Nearby phone experiment</Text>
    {idle && <SettingsPrimary label={hosting ? 'Make discoverable over Bluetooth' : 'Find a phone over Bluetooth'} testID="neighbor-bluetooth" onPress={pairBluetooth} />}
    {idle && !hosting && <SettingsField testID="neighbor-invite-input" accessibilityLabel="Invitation from Android" placeholder="Invitation from Android" value={invite} onChangeText={setInvite} maxLength={512} />}
    {idle && <SettingsPrimary label={hosting ? 'Invite over Wi-Fi' : 'Join over Wi-Fi'} testID="neighbor-pair" disabled={!hosting && !invite} onPress={pair} />}
    {state && !idle && <ActivePairing state={state} invite={invite} hosting={hosting} complete={complete} />}
    {idle && !!state.detail && <Text accessibilityLiveRegion="polite" style={styles.detail}>{state.detail}</Text>}
    {!!failure && <Text accessibilityLiveRegion="polite" style={styles.detail}>{failure}</Text>}
  </>;
}

function ActivePairing({state, invite, hosting, complete}: {
  state: NeighborLinkState;
  invite: string;
  hosting: boolean;
  complete(action: Promise<void>): Promise<void>;
}) {
  const {styles} = useShellStyles(createStyles);
  const connectedLabel = state.transport === 'bluetooth' ? 'Connected over Bluetooth' : 'Connected to nearby phone';
  return <>
    {state.phase === 'inviting' && !!invite && <Text selectable testID="neighbor-invite" style={styles.detail}>{invite}</Text>}
    {!!state.code && <Text testID="neighbor-code" style={styles.detail}>Pairing code {state.code}</Text>}
    {state.phase === 'confirm' && (hosting || state.transport === 'bluetooth') && state.canConfirm !== false && <SettingsPrimary label="Codes match on both phones" testID="neighbor-confirm" onPress={() => void complete(neighborLink.approve())} />}
    <Text testID="neighbor-status" style={styles.detail}>{state.phase === 'connected' ? connectedLabel : state.detail}</Text>
    <SettingsPrimary label="Disconnect" testID="neighbor-close" onPress={() => void complete(neighborLink.close())} />
  </>;
}

const createStyles = (c: ShellPalette, f: ShellFonts) => StyleSheet.create({
  title:{fontFamily:f.medium,color:c.text,fontSize:18},detail:{fontFamily:f.body,color:c.text,fontSize:15},
});
