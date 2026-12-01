import {useEffect, useState} from 'react';
import {PermissionsAndroid, Platform, StyleSheet, Text} from 'react-native';
import {developerToolsEnabled} from '../config/build-info';
import {beginNeighborPair} from '../neighbor/broker';
import {neighborLink, type NeighborLinkState} from '../neighbor/native';
import {useIdentityOwner} from './IdentityOwnerContext';
import {NeighborManagement} from './NeighborManagement';
import {MycoRoomInvite} from './MycoRoomInvite';
import {SettingsField, SettingsPrimary} from './SettingsRoom';
import {useShellStyles, type ShellPalette, type ShellFonts} from './theme';

const connectedLabels = {bluetooth: 'Connected over Bluetooth', fips: 'Connected over FIPS Bluetooth', wifi: 'Connected over Wi-Fi'};

async function allowBluetooth() {
  if (Platform.OS !== 'android') return true;
  if (neighborLink.proximity() !== 'available') return false;
  const {BLUETOOTH_ADVERTISE, BLUETOOTH_CONNECT, BLUETOOTH_SCAN} = PermissionsAndroid.PERMISSIONS;
  const results = await PermissionsAndroid.requestMultiple([BLUETOOTH_ADVERTISE, BLUETOOTH_CONNECT, BLUETOOTH_SCAN]);
  return Object.values(results).every(result => result === PermissionsAndroid.RESULTS.GRANTED);
}

function usePairingStatus() {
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
  return {state,invite,setInvite,failure,setFailure};
}

export function NeighborSettings() {
  const {transition} = useIdentityOwner();
  const {styles} = useShellStyles(createStyles);
  const proximity = neighborLink.proximity();
  const {state,invite,setInvite,failure,setFailure}=usePairingStatus();
  async function complete(action: Promise<void>) {
    setFailure('');
    try { await action; } catch { setFailure('The connection changed. Start pairing again on both phones.'); }
  }
  const hosting = Platform.OS === 'android';
  const idle = state?.phase === 'idle';
  const canPair = idle && proximity === 'available';
  async function connectBluetooth(mode: 'bluetooth' | 'fips' = 'bluetooth') {
    const account = transition.sessionAuthority();
    account.assertActive();
    const existing = await neighborLink.status();
    account.assertActive();
    if (existing.phase !== 'idle') {
      if (existing.transport === mode || (mode === 'bluetooth' && existing.transport === 'fips' && existing.phase === 'connected')) return;
      throw Error('Disconnect the existing connection before pairing.');
    }
    if (!await allowBluetooth()) throw Error('Bluetooth permission required.');
    account.assertActive();
    beginNeighborPair(transition);
    await neighborLink[mode](account.user);
  }
  async function pairBluetooth(mode: 'bluetooth' | 'fips') {
    setFailure('');
    setInvite('');
    try { await connectBluetooth(mode); }
    catch { setFailure('Could not start pairing. Check Bluetooth is on and Nearby devices access is allowed.'); }
  }
  async function pair() {
    setFailure('');
    try {
      beginNeighborPair(transition);
      const account = transition.sessionAuthority();
      account.assertActive();
      if (hosting) setInvite(await neighborLink.host(account.user));
      else await neighborLink.join(invite, account.user);
    } catch {
      setFailure('Pairing did not complete. Check both phones are on the same Wi-Fi and try again.');
    }
  }
  async function joinMyco(invitation:string) {
    await complete((async()=>{
      const account=transition.sessionAuthority();
      if ((await neighborLink.status()).phase!=='idle') throw Error('Disconnect before joining.');
      account.assertActive();
      beginNeighborPair(transition);
      await neighborLink.joinMycoRoom(account.user,invitation);
    })());
  }
  return <>
    {proximity === 'older-android' && <Text style={styles.detail}>Nearby pairing requires Android 12 or later.</Text>}
    {proximity === 'no-radio' && <Text style={styles.detail}>Nearby pairing requires Bluetooth Low Energy hardware.</Text>}
    {state && !idle && <ActivePairing state={state} invite={invite} hosting={hosting} complete={complete} />}
    {idle && !!state.detail && <Text accessibilityLiveRegion="polite" style={styles.detail}>{state.detail}</Text>}
    {!!failure && <Text accessibilityLiveRegion="polite" style={styles.detail}>{failure}</Text>}
    <NeighborManagement transition={transition} connect={connectBluetooth}
      pairing={canPair && <>
        <PairingActions hosting={hosting} invite={invite} setInvite={setInvite} bluetooth={pairBluetooth} wifi={pair}/>
        {neighborLink.supportsMycoRoom() && <MycoRoomInvite join={joinMyco}/>}
      </>}/>
  </>;
}

function PairingActions({hosting,invite,setInvite,bluetooth,wifi}: {
  hosting:boolean;invite:string;setInvite(value:string):void;bluetooth(mode: 'bluetooth' | 'fips'):Promise<void>;wifi():Promise<void>;
}) {
  const {styles}=useShellStyles(createStyles);
  return <>
    <Text style={styles.detail}>Pair with another Hypergolic phone to exchange neighborhood events and files offline.</Text>
    <SettingsPrimary label="Pair a nearby phone" testID="neighbor-bluetooth" onPress={() => void bluetooth('bluetooth')}/>
    {neighborLink.supportsFips() && <>
      <Text style={styles.detail}>While FIPS is on, your phone can relay encrypted traffic for nearby FIPS devices.</Text>
      <SettingsPrimary label="Find phones using FIPS" testID="neighbor-fips" onPress={() => void bluetooth('fips')}/>
    </>}
    {developerToolsEnabled && <>
      {!hosting && <SettingsField testID="neighbor-invite-input" accessibilityLabel="Invitation from Android" placeholder="Invitation from Android" value={invite} onChangeText={setInvite} maxLength={512}/>}
      <SettingsPrimary label={hosting?'Invite over Wi-Fi':'Join over Wi-Fi'} testID="neighbor-pair" disabled={!hosting && !invite} onPress={wifi}/>
    </>}
  </>;
}

function ActivePairing({state, invite, hosting, complete}: {
  state: NeighborLinkState;
  invite: string;
  hosting: boolean;
  complete(action: Promise<void>): Promise<void>;
}) {
  const {styles} = useShellStyles(createStyles);
  const connectedLabel = state.transport ? connectedLabels[state.transport] : 'Connected to nearby phone';
  return <>
    {state.phase === 'inviting' && !!invite && <Text selectable testID="neighbor-invite" style={styles.detail}>{invite}</Text>}
    {!!state.code && <Text testID="neighbor-code" style={styles.detail}>Pairing code {state.code}</Text>}
    {state.phase === 'confirm' && (hosting || state.transport === 'bluetooth' || state.transport === 'fips') && state.canConfirm !== false && <SettingsPrimary label="Codes match on both phones" testID="neighbor-confirm" onPress={() => void complete(neighborLink.approve(state.session, state.code))} />}
    <Text testID="neighbor-status" style={styles.detail}>{state.phase === 'connected' ? connectedLabel : state.detail}</Text>
    <SettingsPrimary label="Disconnect" testID="neighbor-close" onPress={() => void complete(neighborLink.close())} />
  </>;
}

const createStyles = (c: ShellPalette, f: ShellFonts) => StyleSheet.create({
  detail:{fontFamily:f.body,color:c.text,fontSize:15},
});
