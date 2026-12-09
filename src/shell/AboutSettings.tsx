import { useState } from 'react';
import { Linking, StyleSheet, Text, View } from 'react-native';
import { buildInfo } from '../config/build-info';
import { ShellPressable } from './ShellPressable';
import { useShellStyles, type ShellFonts, type ShellPalette } from './theme';

const repository = 'https://github.com/nostrocket/hypergolic';
const links = [
  ['Website', 'https://hypergolic.space'],
  ['Releases and downloads', `${repository}/releases`],
  ['Help and feedback', `${repository}/issues`],
  ['Privacy', `${repository}/blob/main/docs/privacy.md`],
  ['Source and licenses', `${repository}/blob/main/docs/native-dependency-notices.md`],
] as const;

export function AboutSettings() {
  const { styles } = useShellStyles(createStyles);
  const [error, setError] = useState('');
  async function open(url: string) {
    setError('');
    try { await Linking.openURL(url); }
    catch { setError('The link could not be opened. Please try again.'); }
  }
  return <>
    <Text selectable style={styles.detail}>Version {buildInfo.version} · Build {buildInfo.build}{buildInfo.development ? ' · Development' : ''}</Text>
    <View style={styles.group}>{links.map(([label, url], index) => <ShellPressable key={url} accessibilityRole="link" accessibilityHint="Opens in your browser"
      onPress={() => { void open(url); }} style={[styles.link, index < links.length - 1 && styles.divider]}><Text style={styles.label}>{label}</Text><Text accessible={false} importantForAccessibility="no" style={styles.external}>↗</Text></ShellPressable>)}</View>
    {error !== '' && <Text accessibilityLiveRegion="polite" style={styles.detail}>{error}</Text>}
  </>;
}
const createStyles = (colors: ShellPalette, fonts: ShellFonts) => StyleSheet.create({
  group: {backgroundColor: colors.surface, borderRadius: 16, paddingHorizontal: 16},
  link: { paddingVertical: 12, flexDirection: 'row', alignItems: 'center', gap: 12 },
  divider: {borderBottomWidth: StyleSheet.hairlineWidth, borderColor: colors.subtle},
  external: {fontFamily: fonts.body, color: colors.muted, fontSize: 18},
  label: { flex: 1, fontFamily: fonts.medium, color: colors.accent, fontSize: 16 },
  detail: { fontFamily: fonts.body, color: colors.muted, fontSize: 14, lineHeight: 21 },
});
