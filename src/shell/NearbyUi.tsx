import type {ReactNode} from 'react';
import {ScrollView, StyleSheet, Text, View} from 'react-native';
import {SafeAreaView} from 'react-native-safe-area-context';
import type {Failure} from './nearby-model';
import {SettingsSwitch} from './SettingsRoom';
import {SettingsKeyboardViewport} from './SettingsKeyboardViewport';
import {ShellModal} from './ShellModal';
import {ShellPressable} from './ShellPressable';
import {useShellStyles, type ShellFonts, type ShellPalette} from './theme';

type Kind = 'primary' | 'outline' | 'danger' | 'text' | 'warn';

export function Heading({children}: {children: string}) {
  const {styles} = useShellStyles(createStyles);
  return <Text accessibilityRole="header" style={styles.heading}>{children}</Text>;
}

export function Button({label, onPress, kind = 'outline', disabled, testID}: {
  label: string; onPress(): void; kind?: Kind; disabled?: boolean; testID?: string;
}) {
  const {styles} = useShellStyles(createStyles);
  const text = kind === 'primary' ? styles.primaryText : kind === 'danger' ? styles.dangerText : kind === 'text' ? styles.linkText : kind === 'warn' ? styles.warnText : styles.outlineText;
  return <ShellPressable testID={testID} accessibilityRole="button" accessibilityLabel={label} disabled={disabled} onPress={onPress}
    style={[styles.button, kind === 'primary' && styles.primary, kind === 'outline' && styles.outline, kind === 'danger' && styles.danger,
      (kind === 'text' || kind === 'warn') && styles.plain]}>
    <Text style={text}>{label}</Text>
  </ShellPressable>;
}

/** A list row that opens another page. Rows never expand in place. */
export function Row({title, detail, onPress, tone = 'normal', chevron = true, testID}: {
  title: string; detail?: string | undefined; onPress(): void; tone?: 'normal' | 'accent' | 'danger'; chevron?: boolean; testID?: string;
}) {
  const {styles} = useShellStyles(createStyles);
  return <ShellPressable testID={testID} accessibilityRole="button" onPress={onPress} style={styles.row}>
    <View style={styles.rowLabel}>
      <Text style={[styles.rowTitle, tone === 'accent' && styles.accent, tone === 'danger' && styles.dangerInk]}>{title}</Text>
      {!!detail && <Text style={styles.detail}>{detail}</Text>}
    </View>
    {chevron && <Text accessible={false} importantForAccessibility="no" style={styles.chevron}>›</Text>}
  </ShellPressable>;
}

export function Group({children}: {children: ReactNode}) {
  const {styles} = useShellStyles(createStyles);
  return <View style={styles.group}>{children}</View>;
}

export function SwitchRow({title, detail, value, onChange, disabled, testID}: {
  title: string; detail?: string; value: boolean; onChange(value: boolean): void; disabled?: boolean; testID?: string;
}) {
  const {styles} = useShellStyles(createStyles);
  return <View style={styles.switchRow}>
    <View style={styles.rowLabel}>
      <Text style={styles.rowTitle}>{title}</Text>
      {!!detail && <Text style={styles.detail}>{detail}</Text>}
    </View>
    <SettingsSwitch testID={testID} accessibilityLabel={title} accessibilityHint={detail} value={value} disabled={disabled} onValueChange={onChange} />
  </View>;
}

/** An error shown where it happened: the cause, then one button that fixes it. */
export function Notice({problem, fix}: {problem: Failure | null; fix(value: Failure): void}) {
  const {styles} = useShellStyles(createStyles);
  if (!problem) return null;
  return <View style={styles.notice} accessibilityLiveRegion="polite">
    <Text style={styles.noticeText}>{problem.message}</Text>
    <Button kind="text" label={problem.label} onPress={() => fix(problem)} />
  </View>;
}

export function Sheet({visible, onClose, label, children}: {visible: boolean; onClose(): void; label: string; children: ReactNode}) {
  const {styles} = useShellStyles(createStyles);
  return <ShellModal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
    <View style={styles.scrim}>
      <SettingsKeyboardViewport>
        <ShellPressable accessibilityRole="button" accessibilityLabel={`Close ${label}`} dimOnPress={false} onPress={onClose} style={styles.scrimTarget} />
        <SafeAreaView edges={['bottom']} style={styles.sheet} accessibilityViewIsModal>
          <ScrollView keyboardShouldPersistTaps="handled" style={styles.sheetScroll} contentContainerStyle={styles.sheetContent}>
            {children}
          </ScrollView>
        </SafeAreaView>
      </SettingsKeyboardViewport>
    </View>
  </ShellModal>;
}

/** Destructive confirmation. Cancel comes first and the destructive button names its verb and object. */
export function Dialog({visible, title, body, confirm, busy, problem, onConfirm, onCancel, onFix}: {
  visible: boolean; title: string; body: string; confirm: string; busy: boolean; problem: Failure | null;
  onConfirm(): void; onCancel(): void; onFix(value: Failure): void;
}) {
  const {styles} = useShellStyles(createStyles);
  return <ShellModal visible={visible} transparent animationType="fade" onRequestClose={onCancel}>
    <View style={styles.scrimCentered}>
      <ScrollView style={styles.dialog} contentContainerStyle={styles.dialogContent} accessibilityViewIsModal>
        <Text accessibilityRole="header" style={styles.dialogTitle}>{title}</Text>
        <Text style={styles.dialogBody}>{body}</Text>
        <Notice problem={problem} fix={onFix} />
        <View style={styles.dialogActions}>
          <Button testID="nearby-dialog-cancel" label="Cancel" kind="primary" disabled={busy} onPress={onCancel} />
          <Button testID="nearby-dialog-confirm" label={confirm} kind="danger" disabled={busy} onPress={onConfirm} />
        </View>
      </ScrollView>
    </View>
  </ShellModal>;
}

// The destructive tone reuses the palette's existing red; no new token is introduced.
const createStyles = (c: ShellPalette, f: ShellFonts) => StyleSheet.create({
  heading: {fontFamily: f.strong, fontSize: 18, color: c.text, marginTop: 12},
  button: {minHeight: 49, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 16, paddingVertical: 10, borderRadius: 10},
  primary: {backgroundColor: c.primary},
  outline: {borderWidth: 1, borderColor: c.border},
  danger: {backgroundColor: c.accessRequiredUnavailable},
  plain: {minHeight: 44, alignItems: 'flex-start', paddingHorizontal: 0},
  primaryText: {color: c.onPrimary, fontSize: 15, fontFamily: f.strong},
  outlineText: {color: c.text, fontSize: 15, fontFamily: f.strong},
  dangerText: {color: c.onPrimary, fontSize: 15, fontFamily: f.strong},
  linkText: {color: c.accent, fontSize: 15, fontFamily: f.medium},
  warnText: {color: c.accessRequiredUnavailable, fontSize: 16, fontFamily: f.medium},
  group: {borderRadius: 16, backgroundColor: c.surface, paddingHorizontal: 16},
  row: {minHeight: 56, paddingVertical: 11, flexDirection: 'row', alignItems: 'center', gap: 12},
  rowLabel: {flex: 1, gap: 2},
  rowTitle: {fontFamily: f.medium, color: c.text, fontSize: 17, lineHeight: 22},
  detail: {fontFamily: f.body, color: c.muted, fontSize: 14, lineHeight: 19},
  accent: {color: c.accent},
  dangerInk: {color: c.accessRequiredUnavailable},
  chevron: {fontFamily: f.body, fontSize: 24, lineHeight: 28, color: c.muted},
  switchRow: {minHeight: 56, paddingVertical: 8, flexDirection: 'row', alignItems: 'center', gap: 12},
  notice: {backgroundColor: c.surface, borderRadius: 12, padding: 14, gap: 4},
  noticeText: {fontFamily: f.body, color: c.accessRequiredUnavailable, fontSize: 15, lineHeight: 21},
  scrim: {flex: 1, justifyContent: 'flex-end', backgroundColor: c.shade},
  scrimTarget: {flex: 1},
  sheet: {flexShrink: 1, maxHeight: '100%', backgroundColor: c.background, borderTopLeftRadius: 24, borderTopRightRadius: 24},
  sheetScroll: {flexGrow: 0},
  sheetContent: {paddingHorizontal: 24, paddingTop: 20, paddingBottom: 12, gap: 12},
  scrimCentered: {flex: 1, justifyContent: 'center', padding: 24, backgroundColor: c.shade},
  dialogContent: {padding: 20, gap: 12},
  dialog: {flexGrow: 0, backgroundColor: c.background, borderRadius: 20, borderWidth: StyleSheet.hairlineWidth, borderColor: c.border},
  dialogTitle: {fontFamily: f.strong, color: c.text, fontSize: 20},
  dialogBody: {fontFamily: f.body, color: c.muted, fontSize: 16, lineHeight: 23},
  dialogActions: {gap: 8, marginTop: 4},
});
