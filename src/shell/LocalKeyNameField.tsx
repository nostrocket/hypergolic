import {useState} from 'react';
import {StyleSheet, Text, View} from 'react-native';
import type {IdentitySession} from '../security/identity-transition';
import {useIdentityOwner} from './IdentityOwnerContext';
import {SettingsField, SettingsPrimary} from './SettingsRoom';
import {useShellStyles, type ShellFonts, type ShellPalette} from './theme';

export function LocalKeyNameField({session}: {session: IdentitySession}) {
  const {keyNames, transition} = useIdentityOwner();
  const {styles} = useShellStyles(createStyles);
  const [draft, setDraft] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  if (!keyNames) return null;
  const saved = keyNames.selected(session.vault) ?? '';
  const value = draft ?? saved;
  const save = async () => {
    if (busy || value === saved) return;
    setBusy(true);
    try {
      await keyNames.save(session.vault, value, () => {
        const current = transition.getSnapshot();
        if (current.phase !== 'ready' || current.session !== session) throw Error('Identity changed');
      });
      setDraft(null);
      setMessage('Key name saved.');
    } catch { setMessage('Could not save the key name. Try again.'); }
    finally { setBusy(false); }
  };
  return <View style={styles.group}>
    <Text style={styles.label}>Key name on this device</Text>
    <SettingsField testID="identity-local-name" accessibilityLabel="Key name on this device" placeholder="Optional name"
      maxLength={64} editable={!busy} value={value} onChangeText={text => {setDraft(text); setMessage('');}}
      returnKeyType="done" onSubmitEditing={() => { void save(); }} />
    {(value !== saved || busy) && <SettingsPrimary label="Save key name" testID="identity-local-name-save" disabled={busy} onPress={() => { void save(); }} />}
    {message !== '' && <Text accessibilityLiveRegion="polite" style={styles.detail}>{message}</Text>}
  </View>;
}

const createStyles = (colors: ShellPalette, fonts: ShellFonts) => StyleSheet.create({
  group: {gap: 8},
  label: {fontFamily: fonts.medium, color: colors.text, fontSize: 16},
  detail: {fontFamily: fonts.body, color: colors.muted, fontSize: 15},
});
