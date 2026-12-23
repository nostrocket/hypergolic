import {StyleSheet, Text, View} from 'react-native';
import {boundedPublishedTitle} from '../napplets/published-identity';
import {ShellPressable} from './ShellPressable';
import {useShellStyles, type ShellFonts, type ShellPalette} from './theme';

function secretName(path: string) {
  const parts: unknown = JSON.parse(path);
  return boundedPublishedTitle(Array.isArray(parts) ? parts.join('.') : path) || 'Unnamed';
}

/** Lists saved secrets by name. They stay behind unless the person turns this on. */
export function SecretsChoice({secrets, keep, onChange}: {secrets: readonly string[]; keep: boolean; onChange(keep: boolean): void}) {
  const {styles} = useShellStyles(createStyles);
  const detail = secrets.map(secretName).join(', ');
  return <View style={styles.group}>
    <Text accessibilityRole="header" style={styles.title}>Saved secrets</Text>
    <ShellPressable testID="update-keep-secrets" accessibilityRole="checkbox" accessibilityLabel={'Give them to the new version. ' + detail}
      accessibilityState={{checked: keep}} onPress={() => onChange(!keep)} style={[styles.choice, keep && styles.chosen]}>
      <View style={[styles.box, keep && styles.boxChosen]}>{keep && <Text accessible={false} style={styles.mark}>✓</Text>}</View>
      <View style={styles.copy}><Text style={styles.name}>Give them to the new version</Text><Text style={styles.detail}>{detail}</Text></View>
    </ShellPressable>
    <Text style={styles.detail}>{keep ? 'The new version can read them.' : 'You’ll need to enter them again after updating.'}</Text>
  </View>;
}

const createStyles = (colors: ShellPalette, fonts: ShellFonts) => StyleSheet.create({
  group: {gap: 10},
  title: {fontFamily: fonts.strong, color: colors.text, fontSize: 18},
  choice: {flexDirection: 'row', alignItems: 'center', gap: 14, padding: 14, minHeight: 56, borderRadius: 12, borderWidth: 1, borderColor: colors.border},
  chosen: {borderColor: colors.accent, backgroundColor: colors.raised},
  box: {width: 22, height: 22, borderRadius: 6, borderWidth: 2, borderColor: colors.muted, alignItems: 'center', justifyContent: 'center'},
  boxChosen: {borderColor: colors.accent},
  mark: {fontFamily: fonts.strong, color: colors.accent, fontSize: 14, lineHeight: 18},
  copy: {flex: 1, gap: 2},
  name: {fontFamily: fonts.strong, color: colors.text, fontSize: 16},
  detail: {fontFamily: fonts.body, color: colors.muted, fontSize: 15, lineHeight: 21},
});
