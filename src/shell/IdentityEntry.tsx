import {FilePickerView} from '../files/FilePickerView';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { ActivityIndicator, StatusBar, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { FirstRun } from './FirstRun';
import { RecoveryScreen } from './RecoveryScreen';
import { getIdentityState, retryIdentityRead, startIdentity, subscribeIdentity } from '../security/identity-state';
import { ShellBackdrop } from './ShellBackdrop';
import { IdentityShell } from './IdentityShell';
import { useShellStyles, type ShellPalette, type ShellFonts } from './theme';

const unavailableMessages = {
  'read-unavailable': {
    heading: 'Identity storage is unavailable',
    detail: 'Unlock your device, then try opening your identity again.',
  },
  'restart-required': {
    heading: 'Restart Hypergolic',
    detail: 'Close the app completely, then open it again to continue.',
  },
  'recovery-required': {
    heading: 'Your identity needs attention',
    detail: 'Your saved identity could not be opened. Restart the app to try again. Hypergolic has not replaced your identity.',
  },
  'workspace-required': {
    heading: 'Your workspace needs attention',
    detail: 'Your saved workspace could not be opened. Restart the app to try again. Hypergolic has kept your saved data.',
  },
  'device-required': {
    heading: 'Use a physical iPhone',
    detail: 'Simulator cannot provide the file protection required for identity storage. Open Hypergolic on an iPhone to continue.',
  },
} as const;

function OpeningScreen() {
  const { styles, colors, isDark } = useShellStyles(createStyles, true);
  const [showStatus, setShowStatus] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setShowStatus(true), 500);
    return () => clearTimeout(timer);
  }, []);
  return <SafeAreaView style={styles.screen}>
    <ShellBackdrop mood="home" /><StatusBar barStyle={isDark ? "light-content" : "dark-content"} />
    {showStatus && <View style={styles.progress} accessibilityLiveRegion="polite">
      <ActivityIndicator color={colors.accent} accessible={false} />
      <Text style={styles.progressLabel}>Opening your identity…</Text>
    </View>}
  </SafeAreaView>;
}

export function IdentityEntry() {
  const state = useSyncExternalStore(subscribeIdentity, getIdentityState);
  useEffect(() => { startIdentity(); }, []);
  if (state.status === 'ready') return <><IdentityShell owner={state.owner} /><FilePickerView /></>;
  if (state.status === 'opening') return <OpeningScreen />;
  if (state.status === 'choose') return <FirstRun setup={state.setup} />;
  const message = unavailableMessages[state.status];
  return <RecoveryScreen {...message} testID="identity-entry-status"
    {...(state.status === 'read-unavailable' && { onRetry: retryIdentityRead })} />;
}
const createStyles = (colors: ShellPalette, fonts: ShellFonts) => StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.background },
  progress: { alignSelf: 'center', alignItems: 'center', flexDirection: 'row', gap: 10, marginTop: 48, paddingHorizontal: 16, paddingVertical: 10, borderRadius: 20, backgroundColor: colors.surface },
  progressLabel: { fontFamily: fonts.body, color: colors.text, fontSize: 16 },
});
