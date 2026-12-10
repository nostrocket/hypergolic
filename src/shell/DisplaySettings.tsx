import {useSyncExternalStore} from 'react';
import {StyleSheet, Text, View} from 'react-native';
import {SQLiteStorage} from 'expo-sqlite/kv-store';
import {SettingsSwitch} from './SettingsRoom';
import {createDisplayPreferences} from './display-preferences';
import {useShellStyles, type ShellFonts, type ShellPalette} from './theme';

const preferences = createDisplayPreferences(new SQLiteStorage('hypergolic-display-v1.db'));
export function useDisplayPreferences() {
  return useSyncExternalStore(preferences.subscribe, preferences.getSnapshot);
}

export function DisplaySettings() {
  const {styles} = useShellStyles(createStyles);
  const {fullWidth, busy, error} = useDisplayPreferences();
  const title = 'Full-width napplets in portrait';
  return <View>
    <View style={styles.row}>
      <View style={styles.label}>
        <Text style={styles.title}>{title}</Text>
        <Text style={styles.detail}>Hide the side buttons. Use the header to open All napplets.</Text>
      </View>
      <SettingsSwitch testID="display-full-width-portrait" accessibilityLabel={title}
        value={fullWidth} disabled={busy} onValueChange={preferences.setFullWidth} />
    </View>
    {error ? <Text accessibilityLiveRegion="polite" style={styles.detail}>{error}</Text> : null}
  </View>;
}
const createStyles = (colors: ShellPalette, fonts: ShellFonts) => StyleSheet.create({
  row: {backgroundColor: colors.surface, borderRadius: 16, padding: 16, minHeight: 56, flexDirection: 'row', alignItems: 'center', gap: 12},
  label: {flex: 1, gap: 4},
  title: {fontFamily: fonts.medium, color: colors.text, fontSize: 18},
  detail: {fontFamily: fonts.body, color: colors.muted, fontSize: 14, lineHeight: 19},
});
