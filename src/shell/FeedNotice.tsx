import { useContext, useEffect, useSyncExternalStore } from 'react';
import { AccessibilityInfo, Platform, StyleSheet, Text, View } from 'react-native';
import { OwnerContext } from './IdentityOwnerContext';
import { homeVisible } from './pins';
import type { Workspace } from './workspace';
import { ShellPressable } from './ShellPressable';
import { useShellStyles, type ShellFonts, type ShellPalette } from './theme';

const noSubscription = () => () => undefined;
const noNotices = () => undefined;

export function FeedNotice({workspace, hidden}: {workspace: Workspace; hidden: boolean}) {
  const owner = useContext(OwnerContext);
  const service = owner?.feedNotices;
  const rows = useSyncExternalStore(service?.subscribe ?? noSubscription, service?.getSnapshot ?? noNotices);
  const {styles} = useShellStyles(createStyles);
  const notice = hidden || workspace.overview || homeVisible(workspace) ? undefined : rows?.find(row =>
    row.sessionId === workspace.focusedId && row.epoch === owner?.transition.getSnapshot().session.epoch);
  const message = notice?.restart ? 'A live feed stopped reconnecting.' : 'Some posts may be missing from this feed.';
  useEffect(() => {
    if (notice && Platform.OS === 'ios') AccessibilityInfo.announceForAccessibility(message);
  }, [notice, message]);
  if (!notice) return null;
  return <View style={styles.notice} testID="feed-interruption">
    <Text accessibilityLiveRegion="polite" style={styles.message}>{message}</Text>
    {notice.restart && <ShellPressable accessibilityRole="button" onPress={notice.restart}
      style={styles.button}><Text style={styles.action}>Restart</Text></ShellPressable>}
    <ShellPressable accessibilityRole="button" onPress={notice.dismiss}
      style={styles.button}><Text style={styles.action}>Dismiss</Text></ShellPressable>
  </View>;
}

const createStyles = (colors: ShellPalette, fonts: ShellFonts) => StyleSheet.create({
  notice: {backgroundColor: colors.surface, borderBottomWidth: 1, borderColor: colors.subtle,
    flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', paddingHorizontal: 16},
  message: {flexGrow: 1, flexBasis: 170, paddingVertical: 8, color: colors.text, fontFamily: fonts.body, fontSize: 16},
  button: {minHeight: 48, justifyContent: 'center', paddingHorizontal: 8},
  action: {color: colors.accent, fontFamily: fonts.strong, fontSize: 16},
});
