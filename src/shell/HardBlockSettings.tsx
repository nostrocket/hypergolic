import {useState, useSyncExternalStore} from 'react';
import {StyleSheet, Text, View} from 'react-native';
import type {HardBlocks} from '../identity/hard-blocks';
import type {IdentitySession} from '../security/identity-transition';
import {compactPublisher, parsePublicIdentity} from '../security/public-identity';
import {SettingsField} from './SettingsRoom';
import {SettingsSection} from './SettingsSection';
import {ShellPressable as Pressable} from './ShellPressable';
import {useShellStyles, type ShellFonts, type ShellPalette} from './theme';

export function HardBlockSettings({service, session}: {service: HardBlocks; session: IdentitySession}) {
  const {styles} = useShellStyles(createStyles);
  const pubkeys = useSyncExternalStore(service.subscribe, service.getSnapshot);
  const [input, setInput] = useState('');
  const [error, setError] = useState('');
  function change(value: string, block: boolean) {
    let author: string;
    try { author = parsePublicIdentity(value); }
    catch { setError('Enter an npub or 64-character public key.'); return; }
    if (author === session.vault.selectedPubkey) { setError('Enter a different identity.'); return; }
    setError('');
    try {
      service.update(session, author, block);
      if (block) setInput('');
    } catch { setError('The block list could not be saved.'); }
  }
  return <SettingsSection title="Blocked accounts" detail="Hypergolic hides new relay events from these accounts when a napplet requests them." id="identity-blocks">
    {pubkeys === null ? <Text style={styles.text}>Your block list is unavailable.</Text> : <>
      <SettingsField accessibilityLabel="Public key to block" testID="identity-block-key"
        value={input} onChangeText={setInput} autoCapitalize="none" autoCorrect={false} maxLength={128}
        placeholder="npub or public key" onSubmitEditing={() => change(input, true)} />
      <Pressable accessibilityRole="button" testID="identity-block-add" disabled={input.trim() === ''}
        style={styles.action} onPress={() => change(input, true)}><Text style={styles.label}>Block account</Text></Pressable>
      {pubkeys.map(author => <View key={author} style={styles.row}>
        <Text style={styles.text} selectable>{compactPublisher(author)}</Text>
        <Pressable accessibilityRole="button" accessibilityLabel={`Unblock ${compactPublisher(author)}`}
          style={styles.action} onPress={() => change(author, false)}><Text style={styles.label}>Unblock</Text></Pressable>
      </View>)}
    </>}
    {error !== '' && <Text accessibilityLiveRegion="polite" style={styles.text}>{error}</Text>}
  </SettingsSection>;
}

function createStyles(colors: ShellPalette, fonts: ShellFonts) {
  return StyleSheet.create({
    row: {flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', minHeight: 44},
    text: {color: colors.text, fontFamily: fonts.body},
    action: {minHeight: 44, justifyContent: 'center'},
    label: {color: colors.accent, fontFamily: fonts.body},
  });
}
