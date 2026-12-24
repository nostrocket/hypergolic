import { useEffect, useSyncExternalStore } from 'react';
import { AccessibilityInfo, Platform, StyleSheet, Text, View } from 'react-native';
import { homeVisible } from './pins';
import { ShellPressable } from './ShellPressable';
import { useShellStyles, type ShellFonts, type ShellPalette } from './theme';
import type { Workspace } from './workspace';
import type { WorkspaceViews } from './workspace-views';

/** Says that a card was unloaded while it was in the background, on the first return to it. */
export function ReloadNotice({workspace, views, hidden}: {workspace: Workspace; views: WorkspaceViews; hidden: boolean}) {
  const {styles} = useShellStyles(createStyles);
  const reloaded = useSyncExternalStore(views.subscribe, views.getReloaded);
  const session = hidden || workspace.overview || homeVisible(workspace) || reloaded?.sessionId !== workspace.focusedId ? undefined :
    workspace.sessions.find(item => item.id === reloaded?.sessionId);
  const message = session && `${session.title} was reloaded to free up memory.` +
    (reloaded?.mayHaveLostWork ? ' Unsaved changes may have been lost.' : '');
  useEffect(() => {
    if (message && Platform.OS === 'ios') AccessibilityInfo.announceForAccessibility(message);
  }, [message]);
  if (!message) return null;
  return <View style={styles.notice} testID="reload-notice">
    <Text accessibilityLiveRegion="polite" style={styles.message}>{message}</Text>
    <ShellPressable accessibilityRole="button" accessibilityLabel="Dismiss reload message" testID="reload-dismiss"
      onPress={views.dismissReloaded} style={styles.button}><Text style={styles.action}>Dismiss</Text></ShellPressable>
  </View>;
}

const createStyles = (colors: ShellPalette, fonts: ShellFonts) => StyleSheet.create({
  notice: {backgroundColor: colors.surface, borderBottomWidth: 1, borderColor: colors.subtle,
    flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', paddingHorizontal: 16},
  message: {flexGrow: 1, flexBasis: 170, paddingVertical: 8, color: colors.text, fontFamily: fonts.body, fontSize: 16},
  button: {minHeight: 48, justifyContent: 'center', paddingHorizontal: 8},
  action: {color: colors.accent, fontFamily: fonts.strong, fontSize: 16},
});
