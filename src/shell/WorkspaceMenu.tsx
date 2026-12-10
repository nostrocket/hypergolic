import type { NappletDescriptor } from './workspace';
import {formatNpub} from '../security/public-identity';
import { useEffect, useRef, type ReactNode } from 'react';
import { AccessibilityInfo, Platform, Switch, ScrollView, StyleSheet, Text, View, type ViewInstance } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ShellPressable } from './ShellPressable';
import { useShellStyles, type ShellPalette, type ShellFonts } from './theme';

interface Props {
  session: NappletDescriptor; disabled: boolean; pinned?: boolean; onPin?(): void;
  gameControls: boolean; onGameControls(enabled: boolean): void;
  onResetZoom?(): void; zoomResetDisabled?: boolean;
  onDiagnostics?(): void;
  onDismiss(): void; onOverview(): void; onSettings(): void; onNappletSettings?(): void; onClose(): void;
}

/** An in-shell overlay keeps menu dismissal and close/review dialogs in one navigation flow. */
export function WorkspaceMenu({ session, disabled, gameControls, onGameControls, pinned, onPin, onDiagnostics, onDismiss, onOverview, onSettings, onNappletSettings, onResetZoom, zoomResetDisabled, onClose }: Props) {
  const {title} = session;
  const publisher = session.source === 'published' ? session.publisher : undefined;
  const { styles, colors } = useShellStyles(createStyles);
  return <MenuSheet title={title} onDismiss={onDismiss}>
      <Text selectable style={styles.publisher}>{publisher ? `Publisher · ${formatNpub(publisher)}` : 'Built into Hypergolic'}</Text>
      <ShellPressable testID="shell-menu-overview" accessibilityRole="button" accessibilityLabel="All napplets" disabled={disabled} onPress={onOverview} style={styles.action}><View style={styles.overviewLabel}><Text style={styles.label}>All napplets</Text><Text style={styles.hint}>Switch between open napplets.</Text></View><Text accessible={false} style={styles.symbol}>›</Text></ShellPressable>
      {publisher && onDiagnostics && <ShellPressable accessibilityRole="button" disabled={disabled} onPress={onDiagnostics} style={styles.action}><Text style={styles.actionText}>Diagnostics</Text></ShellPressable>}
      {onPin && <ShellPressable testID="shell-pin" accessibilityRole="button" disabled={disabled} onPress={onPin} style={styles.action}><Text style={styles.actionText}>{pinned ? 'Unpin from Home' : 'Pin to Home'}</Text></ShellPressable>}
      <View style={styles.action}>
        <Text accessible={false} style={styles.actionText}>Game controls</Text>
        <Switch testID="shell-game-controls" accessibilityLabel="Game controls"
          accessibilityHint="Prevents text selection and double-tap zoom on game buttons in this napplet."
          disabled={disabled} value={gameControls} onValueChange={onGameControls} trackColor={{true: colors.accent}} />
      </View>
      {onNappletSettings && <ShellPressable testID="shell-menu-napplet-settings" accessibilityRole="button" disabled={disabled} onPress={onNappletSettings} style={styles.action}><Text style={styles.actionText}>Napplet settings</Text><Text accessible={false} style={styles.symbol}>›</Text></ShellPressable>}
      {Platform.OS === 'ios' && onResetZoom && <ShellPressable testID="shell-reset-zoom" accessibilityRole="button" disabled={disabled || zoomResetDisabled}
        accessibilityHint={zoomResetDisabled ? 'Available when this napplet is connected.' : 'Return this napplet to its normal zoom.'}
        onPress={onResetZoom} style={styles.action}><Text style={styles.actionText}>Reset zoom</Text><Text accessible={false} style={styles.symbol}>↺</Text></ShellPressable>}
      <ShellPressable testID="shell-menu-settings" accessibilityRole="button" disabled={disabled} onPress={onSettings} style={styles.action}><Text style={styles.actionText}>Settings</Text><Text accessible={false} style={styles.symbol}>›</Text></ShellPressable>
      <ShellPressable testID="shell-close" accessibilityRole="button" accessibilityLabel={`Close ${title}`} disabled={disabled} onPress={onClose} style={[styles.action, styles.lastAction]}><Text style={styles.actionText}>Close napplet</Text><Text accessible={false} style={styles.symbol}>×</Text></ShellPressable>
  </MenuSheet>;
}

export function OverviewCardMenu({session, onDismiss, onOpen, onClose, onDiagnostics}: {
  session: NappletDescriptor; onDismiss(): void; onOpen(): void; onClose(): void; onDiagnostics(): void;
}) {
  const {styles} = useShellStyles(createStyles);
  return <MenuSheet title={session.title} onDismiss={onDismiss} card>
    <ShellPressable testID="overview-action-open" accessibilityRole="button" onPress={onOpen} style={styles.action}><Text style={styles.actionText}>Open</Text></ShellPressable>
    {session.source === 'published' && <ShellPressable testID="overview-action-diagnostics" accessibilityRole="button" onPress={onDiagnostics} style={styles.action}><Text style={styles.actionText}>Diagnostics</Text></ShellPressable>}
    <ShellPressable testID="overview-action-close" accessibilityRole="button" onPress={onClose} style={[styles.action, styles.lastAction]}><Text style={styles.actionText}>Close napplet</Text></ShellPressable>
  </MenuSheet>;
}

function MenuSheet({title, onDismiss, card = false, children}: {title: string; onDismiss(): void; card?: boolean; children: ReactNode}) {
  const { styles } = useShellStyles(createStyles);
  const insets = useSafeAreaInsets();
  const done = useRef<ViewInstance>(null);
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      done.current?.focus();
      if (done.current) AccessibilityInfo.sendAccessibilityEvent(done.current, 'focus');
    });
    return () => cancelAnimationFrame(frame);
  }, []);
  return <View style={styles.overlay} accessibilityViewIsModal onAccessibilityEscape={onDismiss} testID={card ? 'overview-card-menu' : 'shell-workspace-menu'}>
    <ShellPressable accessibilityRole="button" accessibilityLabel="Dismiss napplet menu" onPress={onDismiss} style={styles.backdrop} />
    <View pointerEvents="box-none" style={[styles.position, { paddingTop: insets.top + 8, paddingBottom: insets.bottom + 8 }]}>
      <View style={styles.frame}>
        {card && <View style={styles.grip} />}
        <View style={styles.heading}>
          <Text accessibilityRole="header" style={styles.title}>{title}</Text>
          <ShellPressable ref={done} testID="shell-menu-done" accessibilityRole="button" onPress={onDismiss} style={[styles.done, card && styles.plainDone]}><Text style={styles.doneText}>Done</Text></ShellPressable>
        </View>
        <ScrollView contentContainerStyle={styles.actions}>
          {children}
        </ScrollView>
      </View>
    </View>
  </View>;
}
const createStyles = (colors: ShellPalette, fonts: ShellFonts) => StyleSheet.create({
  overlay: { ...StyleSheet.absoluteFill, zIndex: 30 },
  backdrop: { ...StyleSheet.absoluteFill, backgroundColor: colors.shade },
  position: { flex: 1, paddingHorizontal: 12, alignItems: 'center', justifyContent: 'flex-end' },
  frame: { width: '100%', maxWidth: 480, maxHeight: '100%', borderRadius: 22, overflow: 'hidden', backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.subtle },
  grip: { alignSelf: 'center', width: 40, height: 4, marginTop: 8, borderRadius: 2, backgroundColor: colors.border },
  plainDone: { backgroundColor: 'transparent' },
  heading: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 18, paddingVertical: 10, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.subtle },
  title: { flex: 1, fontFamily: fonts.strong, fontSize: 23, color: colors.text },
  done: { paddingHorizontal: 12, borderRadius: 12, backgroundColor: colors.raised, justifyContent: 'center' },
  doneText: { fontFamily: fonts.medium, fontSize: 16, color: colors.accent },
  actions: { paddingHorizontal: 18, paddingBottom: 8 },
  publisher: { paddingVertical: 12, color: colors.muted, fontFamily: fonts.body, fontSize: 15, lineHeight: 20 },
  action: { minHeight: 52, paddingVertical: 12, flexDirection: 'row', alignItems: 'center', gap: 14, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.subtle },
  lastAction: { borderBottomWidth: 0 },
  overviewLabel: {flex: 1, gap: 2},
  label: {fontFamily: fonts.body, fontSize: 17, color: colors.text},
  hint: {fontFamily: fonts.body, fontSize: 14, color: colors.muted},
  actionText: { flex: 1, fontFamily: fonts.body, fontSize: 17, color: colors.text },
  symbol: { fontFamily: fonts.body, fontSize: 20, color: colors.muted },
});
