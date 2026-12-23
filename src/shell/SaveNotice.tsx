import {useEffect} from 'react';
import {AccessibilityInfo, Platform, StyleSheet, Text, View} from 'react-native';
import type {UnsavedReason} from '../storage/workspace-controller';
import {ShellPressable} from './ShellPressable';
import {useShellStyles, type ShellFonts, type ShellPalette} from './theme';

const messages: Record<UnsavedReason, string> = {
  'disk-full': 'Not saved. This device is out of storage. Free up some space, then retry.',
  failed: 'Not saved. Your latest changes to Home and open napplets will be lost if the app closes.',
  restart: 'Not saved. Copy any work you need from your napplets, then restart the app.',
};

/** Stays above the workspace until the newest changes are saved. It never covers a napplet. */
export function SaveNotice({reason, saving, onRetry}: {reason: UnsavedReason | null; saving: boolean; onRetry(): void}) {
  const {styles} = useShellStyles(createStyles);
  const message = reason && messages[reason];
  useEffect(() => {
    if (message && Platform.OS === 'ios') AccessibilityInfo.announceForAccessibility(message);
  }, [message]);
  if (!message) return null;
  return <View style={styles.notice} testID="workspace-not-saved">
    <Text accessibilityLiveRegion="polite" style={styles.message}>{message}</Text>
    {reason !== 'restart' && <ShellPressable testID="workspace-save-retry" accessibilityRole="button" accessibilityLabel={saving ? 'Saving' : 'Retry saving'}
      disabled={saving} onPress={onRetry} style={styles.button}><Text style={styles.action}>{saving ? 'Saving…' : 'Retry'}</Text></ShellPressable>}
  </View>;
}

const createStyles = (colors: ShellPalette, fonts: ShellFonts) => StyleSheet.create({
  notice: {backgroundColor: colors.surface, borderBottomWidth: 1, borderColor: colors.subtle,
    flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', paddingHorizontal: 16},
  message: {flexGrow: 1, flexBasis: 170, paddingVertical: 8, color: colors.text, fontFamily: fonts.body, fontSize: 16},
  button: {minHeight: 48, justifyContent: 'center', paddingHorizontal: 8},
  action: {color: colors.accent, fontFamily: fonts.strong, fontSize: 16},
});
