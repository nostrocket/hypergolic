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
  const service = owner?.routing?.reviews;
  const notice = useSyncExternalStore(service?.subscribe ?? noSubscription, service?.getLinkNotice ?? noNotice);
  const visible = !hidden && !workspace.overview && notice && notice.origin.sessionId === workspace.focusedId &&
    notice.origin.epoch === owner?.transition.getSnapshot().session.epoch ? notice : null;
  const {styles} = useShellStyles(createStyles);
  useEffect(() => {
    if (visible && Platform.OS === 'ios') AccessibilityInfo.announceForAccessibility(visible.message);
  }, [visible]);
  if (!visible || !service) return null;
  return <View style={styles.notice} testID="napplet-link-notice">
    <Text accessibilityLiveRegion="polite" style={styles.message}>{visible.message}</Text>
    <ShellPressable accessibilityRole="button" accessibilityLabel="Dismiss link message"
      onPress={() => service.setLinkNotice(visible.origin, null)} style={styles.button}>
      <Text style={styles.action}>Dismiss</Text>
    </ShellPressable>
  </View>;
}

const createStyles = (colors: ShellPalette, fonts: ShellFonts) => StyleSheet.create({
  notice: {backgroundColor: colors.surface, borderBottomWidth: 1, borderColor: colors.subtle, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, gap: 8},
  message: {flex: 1, paddingVertical: 8, color: colors.text, fontFamily: fonts.body, fontSize: 16},
  button: {minHeight: 48, justifyContent: 'center', paddingHorizontal: 8},
  action: {color: colors.accent, fontFamily: fonts.strong, fontSize: 16},
});
