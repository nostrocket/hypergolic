import type { ReactNode } from 'react';
import { ScrollView, StatusBar, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { LaunchHorizon } from './ShellBackdrop';
import { ShellPressable } from './ShellPressable';
import { displayFontSize, useShellStyles, type ShellFonts, type ShellPalette } from './theme';

export function RecoveryScreen({ heading, detail, onRetry, testID, children }: {
  heading: string; detail: string; onRetry?: () => void; testID?: string; children?: ReactNode;
}) {
  const { styles, isDark } = useShellStyles(createStyles);
  const { fontScale } = useWindowDimensions();
  return <SafeAreaView style={styles.screen}>
    <StatusBar barStyle={isDark ? 'light-content' : 'dark-content'} />
    <ScrollView contentContainerStyle={styles.content} testID={testID} accessibilityLiveRegion="polite">
      <View style={styles.card}>
        <LaunchHorizon />
        <View style={styles.message}>
          <Text accessibilityRole="header" style={[styles.heading, { fontSize: displayFontSize(30, fontScale) }]}>{heading}</Text>
          <Text style={styles.detail}>{detail}</Text>
          {onRetry && <ShellPressable accessibilityRole="button" onPress={onRetry} style={styles.retry}><Text style={styles.retryText}>Try again</Text></ShellPressable>}
          {children}
        </View>
      </View>
    </ScrollView>
  </SafeAreaView>;
}

const createStyles = (colors: ShellPalette, fonts: ShellFonts) => StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.background },
  content: { flexGrow: 1, justifyContent: 'center', alignItems: 'center', padding: 20 },
  card: { width: '100%', maxWidth: 520, borderRadius: 20, overflow: 'hidden', backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.subtle },
  message: { padding: 22, gap: 14 },
  heading: { color: colors.text, fontFamily: fonts.strong },
  detail: { color: colors.muted, fontFamily: fonts.body, fontSize: 17, lineHeight: 25 },
  retry: { alignSelf: 'flex-start', justifyContent: 'center', paddingVertical: 10, paddingHorizontal: 20, borderRadius: 12, backgroundColor: colors.primary },
  retryText: { color: colors.onPrimary, fontFamily: fonts.strong, fontSize: 17 },
});
