import { useContext, useSyncExternalStore } from 'react';
import { StyleSheet, Text } from 'react-native';
import { OwnerContext } from './IdentityOwnerContext';
import { ShellPressable } from './ShellPressable';
import { useShellStyles, type ShellFonts, type ShellPalette } from './theme';

const never = () => false;
const noSubscription = () => () => undefined;

/** One quiet line on Home, after the first post from a key that exists only on this device. */
export function BackupReminder({ disabled, onBackup }: { disabled: boolean; onBackup(): void }) {
  const { styles } = useShellStyles(createStyles);
  const reminders = useContext(OwnerContext)?.backupReminders;
  const due = useSyncExternalStore(reminders?.subscribe ?? noSubscription, reminders?.due ?? never);
  if (!due) return null;
  return <ShellPressable accessibilityRole="button" accessibilityLabel="Not backed up. Back up this identity"
    testID="home-backup-reminder" disabled={disabled} onPress={onBackup} style={styles.line}>
    <Text style={styles.text}>Not backed up</Text>
    <Text style={styles.action}>Back up</Text>
  </ShellPressable>;
}

const createStyles = (colors: ShellPalette, fonts: ShellFonts) => StyleSheet.create({
  line: { flexDirection: 'row', flexWrap: 'wrap', alignSelf: 'center', alignItems: 'center', justifyContent: 'center', columnGap: 10, minHeight: 48, paddingHorizontal: 16 },
  text: { color: colors.text, fontFamily: fonts.body, fontSize: 15 },
  action: { color: colors.accent, fontFamily: fonts.strong, fontSize: 15 },
});
