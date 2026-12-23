import { useEffect, useEffectEvent, useState } from 'react';
import { ActivityIndicator, BackHandler, Platform, ScrollView, StatusBar, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import type { IdentitySetup } from '../security/native-identity-vault';
import { isSignerFailureCode, signerFailureMessage } from '../security/signing-methods';
import { LaunchHorizon } from './ShellBackdrop';
import { ShellPressable } from './ShellPressable';
import { displayFontSize, useShellStyles, type ShellFonts, type ShellPalette } from './theme';

function Choice({ title, detail, testID, onPress, primary = false }: {
  title: string; detail: string; testID: string; onPress(): void; primary?: boolean;
}) {
  const { styles } = useShellStyles(createStyles);
  return <ShellPressable accessibilityRole="button" accessibilityLabel={title} accessibilityHint={detail} testID={testID}
    onPress={onPress} style={[styles.choice, primary && styles.primary]}>
    <Text style={[styles.choiceTitle, primary && styles.onPrimary]}>{title}</Text>
    <Text style={[styles.choiceDetail, primary && styles.onPrimary]}>{detail}</Text>
  </ShellPressable>;
}

const waitingText = {
  create: 'Creating your identity…', importKey: 'Waiting for your key…',
  connectRemote: 'Waiting for your signer…', connectAndroid: 'Waiting for your signer…',
} as const;
type Way = keyof typeof waitingText;

function failureText(way: Way, failure: unknown) {
  const code = failure instanceof Error && 'code' in failure ? failure.code : undefined;
  if (isSignerFailureCode(code)) return signerFailureMessage(code);
  return way === 'create' ? 'Your identity was not created. Unlock your device, then try again.'
    : 'That did not finish, and nothing was saved. Try again or choose another way.';
}

function useSetup(setup: IdentitySetup) {
  const [way, setWay] = useState<Way | null>(null);
  const [error, setError] = useState('');
  const start = (next: Way) => {
    if (way) return;
    setWay(next); setError('');
    // After a stored identity the app opens in place of this screen, so the wait stays visible until then.
    void setup[next]().then(stored => { if (!stored) setWay(null); }, failure => { setError(failureText(next, failure)); setWay(null); });
  };
  return { way, error, start };
}

/** Shown once per installation, before any key exists. Keys and signer links are entered in native panels. */
export function FirstRun({ setup }: { setup: IdentitySetup }) {
  const { styles, colors, isDark } = useShellStyles(createStyles);
  const { fontScale } = useWindowDimensions();
  const { way, error, start } = useSetup(setup);
  const [signers, setSigners] = useState(false);
  const back = useEffectEvent(() => {
    if (!signers || way) return false;
    setSigners(false);
    return true;
  });
  useEffect(() => {
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => back());
    return () => subscription.remove();
  }, []);
  // Only Android has signer apps on the same phone. Elsewhere the single way to connect opens directly.
  const chooseSigner = () => { if (Platform.OS === 'android') setSigners(true); else start('connectRemote'); };
  return <SafeAreaView style={styles.screen} testID="first-run">
    <StatusBar barStyle={isDark ? 'light-content' : 'dark-content'} />
    <ScrollView contentContainerStyle={styles.content}>
      <View style={styles.card}>
        <LaunchHorizon />
        <View style={styles.body}>
          <Text accessibilityRole="header" style={[styles.heading, { fontSize: displayFontSize(30, fontScale) }]}>
            {signers ? 'Use a signer app' : 'Welcome to Hypergolic'}</Text>
          <Text style={styles.detail}>{signers ? 'Your private key stays in the signer. It approves what you sign.'
            : 'Your identity is a private key that signs what you post. The same identity works in other Nostr apps.'}</Text>
          {error !== '' && <Text testID="first-run-error" accessibilityLiveRegion="polite" style={styles.error}>{error}</Text>}
          {way ? <View style={styles.waiting}>
            <ActivityIndicator color={colors.accent} accessible={false} />
            <Text accessibilityLiveRegion="polite" style={styles.detail}>{waitingText[way]}</Text>
            {(way === 'connectRemote' || way === 'connectAndroid') && <ShellPressable accessibilityRole="button" testID="first-run-cancel"
              onPress={() => setup.cancel()} style={styles.quiet}><Text style={styles.quietText}>Cancel</Text></ShellPressable>}
          </View> : signers ? <>
            <Choice title="Signer app on this phone" detail="For example Amber." testID="first-run-android-signer" onPress={() => start('connectAndroid')} primary />
            <Choice title="Remote signer" detail="Paste a bunker link from another device or service." testID="first-run-remote-signer" onPress={() => start('connectRemote')} />
            <ShellPressable accessibilityRole="button" testID="first-run-back" onPress={() => setSigners(false)} style={styles.quiet}>
              <Text style={styles.quietText}>Back</Text></ShellPressable>
          </> : <>
            <Choice title="Create a new identity" detail="Make a new key and keep it on this device." testID="first-run-create" onPress={() => start('create')} primary />
            <Choice title="I have a key" detail="Enter an nsec or an encrypted backup." testID="first-run-import" onPress={() => start('importKey')} />
            <Choice title="Use a signer app" detail="Keep your key in another app." testID="first-run-signer" onPress={chooseSigner} />
          </>}
        </View>
      </View>
    </ScrollView>
  </SafeAreaView>;
}

const createStyles = (colors: ShellPalette, fonts: ShellFonts) => StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.background },
  content: { flexGrow: 1, justifyContent: 'center', alignItems: 'center', padding: 20 },
  card: { width: '100%', maxWidth: 520, borderRadius: 20, overflow: 'hidden', backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.subtle },
  body: { padding: 22, gap: 14 },
  heading: { color: colors.text, fontFamily: fonts.strong },
  detail: { color: colors.muted, fontFamily: fonts.body, fontSize: 17, lineHeight: 25 },
  error: { color: colors.accessRequiredUnavailable, fontFamily: fonts.medium, fontSize: 16, lineHeight: 23 },
  choice: { minHeight: 64, justifyContent: 'center', gap: 2, paddingVertical: 12, paddingHorizontal: 16, borderRadius: 14, borderWidth: 1, borderColor: colors.subtle, backgroundColor: colors.raised },
  primary: { backgroundColor: colors.primary, borderColor: colors.primary },
  onPrimary: { color: colors.onPrimary },
  choiceTitle: { color: colors.text, fontFamily: fonts.strong, fontSize: 18 },
  choiceDetail: { color: colors.muted, fontFamily: fonts.body, fontSize: 15, lineHeight: 21 },
  waiting: { alignItems: 'center', gap: 12, paddingVertical: 16 },
  quiet: { alignSelf: 'center', minHeight: 48, justifyContent: 'center', paddingHorizontal: 20 },
  quietText: { color: colors.accent, fontFamily: fonts.strong, fontSize: 16 },
});
