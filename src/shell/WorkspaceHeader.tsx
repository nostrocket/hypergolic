import type { Ref } from 'react';
import { Platform, StatusBar, StyleSheet, Text, type ViewInstance } from 'react-native';
import { Header, type ShellIdentity } from './Header';
import type { NappletDescriptor } from './workspace';
import { ShellPressable } from './ShellPressable';
import { useShellStyles, type ShellPalette, type ShellFonts } from './theme';

const createStyles = (colors: ShellPalette, fonts: ShellFonts) => StyleSheet.create({
  overlay: {position: 'absolute', zIndex: 5, top: 4},
  left: {left: 4}, right: {right: 4}, header: {alignSelf: 'flex-start'},
  exit: {paddingHorizontal: 12, justifyContent: 'center',
    backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border, borderRadius: 12},
  label: {fontFamily: fonts.strong, color: colors.text},
});
export function WorkspaceHeader({ caller, onReturn, fullscreen, exitPlacement, overview, home = false, focused, identity, disabled, menuAnchor, onSettings, onHome, onOverview, onMenu, onAudioOpen }: {
  onAudioOpen(id: string): void;
  caller?: string; onReturn(): void;
  exitPlacement: 'left' | 'right' | 'header' | null; fullscreen: boolean; overview: boolean; home?: boolean; focused: NappletDescriptor | undefined; identity?: ShellIdentity; disabled: boolean;
  menuAnchor: Ref<ViewInstance>; onSettings(): void; onHome(): void; onOverview(): void; onMenu(): void;
}) {
  const { isDark, styles } = useShellStyles(createStyles);
  const activeCard = overview ? undefined : focused;
  const compact = activeCard !== undefined;
  return <>
    <StatusBar hidden={Platform.OS === 'ios' ? fullscreen : undefined} barStyle={isDark ? 'light-content' : 'dark-content'} />
    {fullscreen && exitPlacement && <ShellPressable testID="fullscreen-overview" accessibilityRole="button" disabled={disabled}
      accessibilityLabel={caller ? `Back to ${caller}` : undefined} onPress={caller ? onReturn : onOverview} style={[styles.exit, exitPlacement !== 'header' && styles.overlay, styles[exitPlacement]]}><Text numberOfLines={1} style={styles.label}>{caller ? `‹ Back to ${caller}` : 'All napplets'}</Text></ShellPressable>}
    {!fullscreen && <Header title={overview ? 'Hypergolic' : focused?.title ?? 'Hypergolic'} identity={identity} disabled={disabled}
      caller={caller} onReturn={onReturn} compact={compact} wallpaper={home} menuAnchor={menuAnchor} onSettings={onSettings} onHome={onHome}
      focusedId={activeCard?.id} onAudioOpen={onAudioOpen} onOverview={compact ? onOverview : undefined} onMenu={compact ? onMenu : undefined} />}
  </>;
}
