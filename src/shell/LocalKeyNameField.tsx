import {useRef, useState} from 'react';
import {StyleSheet, Text, View} from 'react-native';
import type {IdentitySession} from '../security/identity-transition';
import {useIdentityOwner} from './IdentityOwnerContext';
import {SettingsField, SettingsPrimary} from './SettingsRoom';
import {useShellStyles, type ShellFonts, type ShellPalette} from './theme';

export function LocalKeyNameField({session}: {session: IdentitySession}) {
  const {keyNames, transition} = useIdentityOwner();
  const {styles} = useShellStyles(createStyles);
  const latestText = useRef('');
  const [dirty, setDirty] = useState(false);
  const [savedEdit, setSavedEdit] = useState(0);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  if (!keyNames) return null;
  const saved = keyNames.selected(session.vault) ?? '';
  const save = async (value: string) => {
    if (busy || value === saved) return;
    setBusy(true);
    try {
      await keyNames.save(session.vault, value, () => {
        const current = transition.getSnapshot();
        if (current.phase !== 'ready' || current.session !== session) throw Error('Identity changed');
      });
      setDirty(false);
      setSavedEdit(previous => previous + 1);
      setMessage('Key name saved.');
    } catch { setMessage('Could not save the key name. Try again.'); }
    finally { setBusy(false); }
  };
  return <View style={styles.group}>
    <Text style={styles.label}>Key name on this device</Text>
    <SettingsField key={savedEdit} testID="identity-local-name" accessibilityLabel="Key name on this device" placeholder="Optional name"
      maxLength={64} editable={!busy} defaultValue={saved} onChangeText={text => {
        latestText.current = text; setDirty(text !== saved); setMessage('');
      }} returnKeyType="done" onSubmitEditing={event => { void save(event.nativeEvent.text); }} />
    {(dirty || busy) && <SettingsPrimary label="Save key name" testID="identity-local-name-save" disabled={busy}
      onPress={() => { void save(latestText.current); }} />}
    {message !== '' && <Text accessibilityLiveRegion="polite" style={styles.detail}>{message}</Text>}
  </View>;
}

const createStyles = (colors: ShellPalette, fonts: ShellFonts) => StyleSheet.create({
  group: {gap: 8},
  label: {fontFamily: fonts.medium, color: colors.text, fontSize: 16},
  detail: {fontFamily: fonts.body, color: colors.muted, fontSize: 15},
});
