import {useRef, useState} from 'react';
import {Platform, StyleSheet, Text} from 'react-native';
import {beginNeighborPair} from '../neighbor/broker';
import {neighborLink} from '../neighbor/native';
import {useIdentityOwner} from './IdentityOwnerContext';
import {MycoRoomInvite} from './MycoRoomInvite';
import {failure, type Failure} from './nearby-model';
import {Button, Heading, Notice} from './NearbyUi';
import {SettingsField} from './SettingsRoom';
import {useShellStyles, type ShellFonts, type ShellPalette} from './theme';
import {useNearbyLink} from './useNearbyLink';

/** Wi-Fi invitations and Myco rooms are test paths, kept out of the Nearby page. */
export function NearbyDeveloperTools() {
  const {transition} = useIdentityOwner();
  const {styles} = useShellStyles(createStyles);
  const {link} = useNearbyLink();
  const [invite, setInvite] = useState('');
  const [problem, setProblem] = useState<Failure | null>(null);
  const last = useRef<() => void>(() => {});
  const hosting = Platform.OS === 'android';
  const idle = link?.phase === 'idle';
  async function wifi() {
    last.current = () => { void wifi(); };
    setProblem(null);
    try {
      beginNeighborPair(transition);
      const account = transition.sessionAuthority();
      account.assertActive();
      if (hosting) setInvite(await neighborLink.host(account.user));
      else await neighborLink.join(invite, account.user);
    } catch { setProblem(failure('Pairing did not complete. Check both phones are on the same Wi-Fi.', 'retry')); }
  }
  async function myco(invitation: string) {
    last.current = () => { void myco(invitation); };
    setProblem(null);
    try {
      const account = transition.sessionAuthority();
      if ((await neighborLink.status()).phase !== 'idle') throw Error('busy');
      account.assertActive();
      beginNeighborPair(transition);
      await neighborLink.joinMycoRoom(account.user, invitation);
    } catch { setProblem(failure('Couldn’t join the Myco room. Stop any open connection, then try again.', 'retry')); }
  }
  if (!idle) return null;
  return <>
    <Heading>Nearby test connections</Heading>
    {hosting && !!invite && <Text selectable testID="neighbor-invite" style={styles.detail}>{invite}</Text>}
    {!hosting && <SettingsField testID="neighbor-invite-input" accessibilityLabel="Invitation from Android" placeholder="Invitation from Android"
      value={invite} onChangeText={setInvite} maxLength={512} />}
    <Button testID="neighbor-pair" kind="primary" label={hosting ? 'Invite over Wi-Fi' : 'Join over Wi-Fi'} disabled={!hosting && !invite} onPress={() => void wifi()} />
    {neighborLink.supportsMycoRoom() && <MycoRoomInvite join={myco} />}
    <Notice problem={problem} fix={() => last.current()} />
  </>;
}

const createStyles = (c: ShellPalette, f: ShellFonts) => StyleSheet.create({
  detail: {fontFamily: f.body, color: c.text, fontSize: 15},
});
