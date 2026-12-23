import {useEffect, useState} from 'react';
import {ActivityIndicator, StyleSheet, Text} from 'react-native';
import type {IdentitySession, IdentityTransition} from '../security/identity-transition';
import type {IdentitySettingsActions} from '../security/native-identity-actions';
import {deviceAuthenticationAdvice} from './device-authentication-copy';
import {SettingsForm} from './SettingsForm';
import {ShellPressable as Pressable} from './ShellPressable';
import {useShellStyles, type ShellFonts, type ShellPalette} from './theme';

function Action({title, testID, onPress}: {title: string; testID: string; onPress(): void}) {
  const {styles} = useShellStyles(createStyles);
  return <Pressable accessibilityRole="button" testID={testID} onPress={onPress} style={styles.action}>
    <Text style={styles.actionText}>{title}</Text>
  </Pressable>;
}

export type DeletionReview = Readonly<{ pubkey: string; session: IdentitySession }>;
export function DeleteIdentity({ review, transition, actions, npub, busy, onClose }: {
  review: DeletionReview; transition: IdentityTransition; actions: IdentitySettingsActions;
  npub: string; busy: boolean; onClose: () => void;
}) {
  const { styles, colors } = useShellStyles(createStyles);
  const [available, setAvailable] = useState<boolean | null>(null);
  useEffect(() => {
    let mounted = true;
    void actions.isDeletionAvailable().then(value => { if (mounted) setAvailable(value); });
    return () => { mounted = false; };
  }, [actions]);
  const confirm = () => {
    if (available !== true || busy) return;
    void actions.confirmDevice('removal').then(confirmed =>
      confirmed ? transition.deleteInactive(review.pubkey, review.session) : undefined).catch(() => undefined).finally(() => {
      try { actions.endSettings(); } catch { /* Native authority also checks its lifetime. */ }
      onClose();
    });
  };
  return <SettingsForm action={available === true && !busy ? {label: "Authenticate and delete", testID: "identity-delete-confirm", onPress: confirm} : undefined}>
    <Text accessibilityRole="header" style={styles.title}>{busy ? 'Confirm on your device' : 'Delete saved identity?'}</Text>
    <Text selectable testID="identity-delete-npub" style={styles.npub}>{npub}</Text>
    <Text style={styles.detail}>This permanently deletes this account’s local key, saved signer connections and napplet data from this device. Napplet data includes saved files, settings and permissions, but not offline audio. Keep a separate backup of any local key you need to restore. Your currently selected identity and open napplets stay as they are.</Text>
    {busy ? <>
      <ActivityIndicator color={colors.accent} />
      <Action title="Cancel deletion" testID="identity-delete-cancel-auth" onPress={() => { transition.cancelDeletion(review.session); try { actions.cancelDeletion(); } catch { /* Revoked locally before native cleanup. */ } }} />
    </> : <>
      <Action title="Keep identity" testID="identity-delete-cancel" onPress={onClose} />
      {available !== true && <Text testID="identity-delete-unavailable" style={styles.detail}>{available === null ? 'Checking device authentication…' : deviceAuthenticationAdvice('delete an identity')}</Text>}
    </>}
  </SettingsForm>;
}

const createStyles = (colors: ShellPalette, fonts: ShellFonts) => StyleSheet.create({
  title: {fontFamily: fonts.display, fontSize: 28, color: colors.text},
  detail: {fontFamily: fonts.body, color: colors.muted, fontSize: 16, lineHeight: 24},
  npub: {fontFamily: fonts.mono, color: colors.text, fontSize: 12, lineHeight: 20},
  action: {paddingHorizontal: 16, paddingVertical: 12, minHeight: 48, borderRadius: 10, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.subtle, justifyContent: 'center'},
  actionText: {fontFamily: fonts.medium, color: colors.accent, fontSize: 16},
});
