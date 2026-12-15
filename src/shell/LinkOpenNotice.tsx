import { useContext, useEffect, useSyncExternalStore } from 'react';
import { AccessibilityInfo, Platform, StyleSheet, Text, View } from 'react-native';
import { OwnerContext } from './IdentityOwnerContext';
import type { Workspace } from './workspace';
import type { LinkOpenFeedback } from '../links/link-open-feedback';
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
  useEffect(() => {
    if (visible && !visible.review && Platform.OS === 'ios') AccessibilityInfo.announceForAccessibility(visible.message);
  }, [visible]);
  if (!visible) return null;
  return <LinkNoticeContent notice={visible} />;
}

function LinkNoticeContent({notice}: {notice: NonNullable<ReturnType<LinkOpenFeedback['getSnapshot']>>}) {
  const {styles} = useShellStyles(createStyles);
  const {review, action, message, dismiss} = notice;
  const stacked = Boolean(review || action);
  return <View style={[styles.notice, stacked && styles.withAction]} testID="napplet-link-notice">
    <Text accessibilityLiveRegion={review ? 'none' : 'polite'} numberOfLines={review ? 2 : undefined}
      style={[styles.message, !stacked && styles.inline]}>{message}</Text>
    <View style={styles.actions}>
      {review && <ShellPressable accessibilityRole="button" testID="napplet-link-review"
        onPress={review} style={styles.button}><Text style={styles.action}>Review request</Text></ShellPressable>}
      {action && <ShellPressable accessibilityRole="button" testID="napplet-link-action"
        onPress={action.perform} style={styles.button}><Text style={styles.action}>{action.label}</Text></ShellPressable>}
      <ShellPressable accessibilityRole="button" accessibilityLabel="Dismiss link message"
        onPress={dismiss} style={styles.button}><Text style={styles.action}>Dismiss</Text></ShellPressable>
    </View>
  </View>;
}

const createStyles = (colors: ShellPalette, fonts: ShellFonts) => StyleSheet.create({
  notice: {backgroundColor: colors.surface, borderBottomWidth: 1, borderColor: colors.subtle, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, gap: 8},
  withAction: {flexDirection: 'column', alignItems: 'stretch', gap: 0},
  actions: {flexDirection: 'row', flexWrap: 'wrap'},
  inline: {flex: 1},
  message: {paddingVertical: 8, color: colors.text, fontFamily: fonts.body, fontSize: 16},
  button: {minHeight: 48, justifyContent: 'center', paddingHorizontal: 8},
  action: {color: colors.accent, fontFamily: fonts.strong, fontSize: 16},
});
