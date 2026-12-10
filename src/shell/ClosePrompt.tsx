import { reviewStyles } from './review-styles';
import { TrustedBand } from './TrustedBand';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useRef } from 'react';
import { AccessibilityInfo, ScrollView, StyleSheet, Text, View, type ViewInstance } from 'react-native';
import { ShellModal as Modal } from './ShellModal';
import { ShellPressable as Pressable } from './ShellPressable';
import { useShellStyles, type ShellPalette, type ShellFonts } from './theme';

interface Props { title: string | null; onKeepOpen: () => void; onClose: () => void; onDismiss: () => void }
export function ClosePrompt({ title, onKeepOpen, onClose, onDismiss }: Props) {
  const { styles } = useShellStyles(createStyles);
  const keep = useRef<ViewInstance>(null);
  const insets = useSafeAreaInsets();
  return (
    <Modal visible={title !== null} transparent animationType="none" onRequestClose={onKeepOpen} onDismiss={onDismiss} onShow={() => {
      keep.current?.focus();
      if (keep.current) AccessibilityInfo.sendAccessibilityEvent(keep.current, 'focus');
    }}>
      <View style={[styles.backdrop, {paddingLeft: insets.left, paddingRight: insets.right}]}>
        <View style={[styles.sheet, { paddingBottom: Math.max(insets.bottom, 16) }]} accessibilityViewIsModal><TrustedBand label="Close napplet" /><ScrollView contentContainerStyle={styles.dialog}>
          <Text accessibilityRole="header" style={styles.title}>Close {title}?</Text>
          <Text style={styles.text}>Any edits you haven’t saved in {title} may be lost. Keep it open to return to your work.</Text>
          <Pressable ref={keep} testID="close-keep-open" accessibilityRole="button" onPress={onKeepOpen} style={styles.primary}><Text style={styles.primaryText}>Keep open</Text></Pressable>
          <Pressable testID="close-confirm" accessibilityRole="button" onPress={onClose} style={styles.secondary}><Text style={styles.secondaryText}>Close anyway</Text></Pressable>
        </ScrollView></View>
      </View>
    </Modal>
  );
}
const createStyles = (colors: ShellPalette, fonts: ShellFonts) => StyleSheet.create({
  ...reviewStyles(colors, fonts),
  dialog: { padding: 24, gap: 14 },
});
