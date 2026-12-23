import { requireNativeModule } from 'expo';
import { useState } from 'react';
import { ActivityIndicator, Platform, StyleSheet, Text, View } from 'react-native';
import { buildInfo } from '../config/build-info';
import { RecoveryScreen } from './RecoveryScreen';
import { ShellPressable } from './ShellPressable';
import { useShellStyles, type ShellFonts, type ShellPalette } from './theme';

interface ClipboardModule { copyDiagnostics(text: string): Promise<void> }

/** Versions and an error code only. It never reads the vault, so it cannot name an account or a key. */
const recoveryReport = (code: string | undefined) => ['Hypergolic identity report',
  `App: ${buildInfo.version} (${buildInfo.build})`, `System: ${Platform.OS} ${Platform.Version}`,
  `Problem: ${code ?? 'UNKNOWN'}`].join('\n');

/** Shown when the saved identity cannot be opened. The key or backup is entered in the native panel. */
export function IdentityRecovery({ code, restore }: { code?: string; restore?: () => Promise<boolean> }) {
  const { styles, colors } = useShellStyles(createStyles);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState('Copy report');
  const start = async () => {
    if (!restore || busy) return;
    setBusy(true); setError('');
    // After a stored identity the app opens in place of this screen, so the wait stays visible until then.
    try { if (!await restore()) setBusy(false); }
    catch { setError('Your identity was not restored, and nothing was changed. Unlock your device, then try again.'); setBusy(false); }
  };
  const copy = async () => {
    try { await requireNativeModule<ClipboardModule>('HypergolicNappletHost').copyDiagnostics(recoveryReport(code)); setCopied('Report copied'); }
    catch { setCopied('Copy failed. Try again'); }
  };
  return <RecoveryScreen testID="identity-entry-status" heading="Your identity needs attention"
    detail={`Your saved identity could not be opened. Close the app completely, then open it again.${restore ? ' If you still see this, restore your identity from a backup.' : ''}`}>
    {restore && <Text style={styles.detail}>You need your private key, or an encrypted backup and its password. Each backup restores one identity, and you can add others in Settings. The record that could not be opened stays on this device.</Text>}
    {error !== '' && <Text testID="identity-recovery-error" accessibilityLiveRegion="polite" style={styles.error}>{error}</Text>}
    {busy ? <View style={styles.waiting}><ActivityIndicator color={colors.accent} accessible={false} />
      <Text accessibilityLiveRegion="polite" style={styles.detail}>Waiting for your backup…</Text></View> : <>
      {restore && <ShellPressable accessibilityRole="button" testID="identity-recovery-restore" onPress={() => { void start(); }} style={styles.restore}>
        <Text style={styles.restoreText}>Restore from backup</Text></ShellPressable>}
      <ShellPressable accessibilityRole="button" testID="identity-recovery-report" accessibilityHint="Copies app versions and an error code. It has no keys or account names."
        onPress={() => { void copy(); }} style={styles.quiet}><Text accessibilityLiveRegion="polite" style={styles.quietText}>{copied}</Text></ShellPressable>
    </>}
  </RecoveryScreen>;
}

const createStyles = (colors: ShellPalette, fonts: ShellFonts) => StyleSheet.create({
  detail: { color: colors.muted, fontFamily: fonts.body, fontSize: 17, lineHeight: 25 },
  error: { color: colors.accessRequiredUnavailable, fontFamily: fonts.medium, fontSize: 16, lineHeight: 23 },
  waiting: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 48 },
  restore: { minHeight: 48, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 20, borderRadius: 12, backgroundColor: colors.primary },
  restoreText: { color: colors.onPrimary, fontFamily: fonts.strong, fontSize: 17 },
  quiet: { minHeight: 48, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 20 },
  quietText: { color: colors.accent, fontFamily: fonts.strong, fontSize: 16 },
});
