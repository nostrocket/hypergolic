import { useContext, useEffect, useSyncExternalStore } from 'react';
import { AccessibilityInfo, Platform, StyleSheet, Text, View } from 'react-native';
import { OwnerContext } from './IdentityOwnerContext';
import type { Workspace } from './workspace';
import { ShellPressable } from './ShellPressable';
import { useShellStyles, type ShellFonts, type ShellPalette } from './theme';

const noSubscription = () => () => undefined;
const noNotice = () => null;

export function LinkOpenNotice({workspace, hidden}: {workspace: Workspace; hidden: boolean}) {
  const owner = useContext(OwnerContext);
  const service = owner?.routing?.reviews.linkFeedback;
  const notice = useSyncExternalStore(service?.subscribe ?? noSubscription, service?.getSnapshot ?? noNotice);
  const visible = !hidden && !workspace.overview && notice && notice.origin.sessionId === workspace.focusedId &&
    notice.origin.epoch === owner?.transition.getSnapshot().session.epoch ? notice : null;
  const {styles} = useShellStyles(createStyles);
  useEffect(() => {
    if (visible && !visible.review && Platform.OS === 'ios') AccessibilityInfo.announceForAccessibility(visible.message);
  }, [visible]);
  if (!visible) return null;
  return <View style={[styles.notice, visible.review && styles.quiet]} testID="napplet-link-notice">
    <Text accessibilityLiveRegion={visible.review ? 'none' : 'polite'} numberOfLines={visible.review ? 2 : undefined}
      style={[styles.message, !visible.review && styles.inline]}>{visible.message}</Text>
    <View style={styles.actions}>
      {visible.review && <ShellPressable accessibilityRole="button" testID="napplet-link-review"
        onPress={visible.review} style={styles.button}><Text style={styles.action}>Review request</Text></ShellPressable>}
      <ShellPressable accessibilityRole="button" accessibilityLabel="Dismiss link message"
        onPress={visible.dismiss} style={styles.button}><Text style={styles.action}>Dismiss</Text></ShellPressable>
    </View>
  </View>;
}

const createStyles = (colors: ShellPalette, fonts: ShellFonts) => StyleSheet.create({
  notice: {backgroundColor: colors.surface, borderBottomWidth: 1, borderColor: colors.subtle, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, gap: 8},
  quiet: {flexDirection: 'column', alignItems: 'stretch', gap: 0},
  actions: {flexDirection: 'row', flexWrap: 'wrap'},
  inline: {flex: 1},
  message: {paddingVertical: 8, color: colors.text, fontFamily: fonts.body, fontSize: 16},
  button: {minHeight: 48, justifyContent: 'center', paddingHorizontal: 8},
  action: {color: colors.accent, fontFamily: fonts.strong, fontSize: 16},
});
