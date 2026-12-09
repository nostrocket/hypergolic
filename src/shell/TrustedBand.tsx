import { StyleSheet, Text, View } from 'react-native';
import { useShellStyles, type ShellFonts, type ShellPalette } from './theme';

/** A shell-owned edge, outside the bounded guest viewport. It is not publisher verification. */
export function TrustedBand({ label = 'Trusted request' }: { label?: string }) {
  const { styles } = useShellStyles(createStyles);
  return <View style={styles.band} accessible accessibilityLabel={`Hypergolic. ${label}`}>
    <View style={styles.brand}>
      <View style={styles.mark}><View style={styles.core} /></View>
      <Text style={styles.wordmark}>Hypergolic</Text>
    </View>
    <Text style={styles.label}>{label}</Text>
  </View>;
}

const createStyles = (colors: ShellPalette, fonts: ShellFonts) => StyleSheet.create({
  band: { minHeight: 44, paddingHorizontal: 18, paddingVertical: 12, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8, backgroundColor: colors.raised, borderTopWidth: 3, borderTopColor: colors.accent },
  brand: { flexDirection: 'row', alignItems: 'center', gap: 9 },
  mark: { width: 17, height: 17, borderRadius: 6, borderWidth: 1.5, borderColor: colors.accent, alignItems: 'center', justifyContent: 'center' },
  core: { width: 5, height: 5, borderRadius: 2, backgroundColor: colors.accent },
  wordmark: { fontFamily: fonts.strong, color: colors.text, fontSize: 15 },
  label: { fontFamily: fonts.medium, color: colors.text, fontSize: 15 },
});
