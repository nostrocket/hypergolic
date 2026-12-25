import type { ReactNode, Ref } from 'react';
import { Platform, StatusBar, StyleSheet, Text, View, type ViewInstance } from 'react-native';
import { Header, type ShellIdentity } from './Header';
import type { NappletDescriptor } from './workspace';
import { ShellPressable } from './ShellPressable';
import { useShellStyles, type ShellPalette, type ShellFonts } from './theme';

const createStyles = (colors: ShellPalette, fonts: ShellFonts) => StyleSheet.create({
  strip: {flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 6},
  reserved: {flexShrink: 1, minHeight: 48},
  overlay: {position: 'absolute', zIndex: 5, top: 4},
  left: {left: 4}, right: {right: 4}, header: {alignSelf: 'flex-start'},
  exit: {paddingHorizontal: 12, justifyContent: 'center',
    backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border, borderRadius: 12},
  label: {fontFamily: fonts.strong, color: colors.text},
});
interface HeaderProps {
  nearby?: ReactNode; signing?: ReactNode;
  onAudioOpen(id: string): void;
  caller?: string; onReturn(): void;
  exitPlacement: 'left' | 'right' | 'header' | null; fullscreen: boolean; overview: boolean; home?: boolean; focused: NappletDescriptor | undefined; identity?: ShellIdentity; disabled: boolean;
  menuAnchor: Ref<ViewInstance>; onSettings(): void; onHome(): void; onOverview(): void; onMenu(): void;
}

function FullscreenHeader({nearby, signing, exitPlacement, caller, disabled, onReturn, onOverview}:
  Pick<HeaderProps, 'nearby' | 'signing' | 'exitPlacement' | 'caller' | 'disabled' | 'onReturn' | 'onOverview'>) {
  const {styles} = useShellStyles(createStyles);
  const reserve = !!(nearby || signing);
  const placement = reserve ? 'header' : exitPlacement;
  const exit = placement && <ShellPressable testID="fullscreen-overview" accessibilityRole="button" disabled={disabled}
    accessibilityLabel={caller ? `Back to ${caller}` : undefined} onPress={caller ? onReturn : onOverview}
    style={[styles.exit, placement !== 'header' && styles.overlay, styles[placement], reserve && styles.reserved]}>
    <Text numberOfLines={1} style={styles.label}>{caller ? `‹ Back to ${caller}` : 'All napplets'}</Text>
  </ShellPressable>;
  return reserve ? <View style={styles.strip}>{exit}{nearby}{signing}</View> : exit;
}

export function WorkspaceHeader({ nearby, signing, caller, onReturn, fullscreen, exitPlacement, overview, home = false, focused, identity, disabled, menuAnchor, onSettings, onHome, onOverview, onMenu, onAudioOpen }: HeaderProps) {
  const {isDark} = useShellStyles(createStyles);
  const activeCard = overview ? undefined : focused;
  const compact = activeCard !== undefined;
  return <>
    <StatusBar hidden={Platform.OS === 'ios' ? fullscreen : undefined} barStyle={isDark ? 'light-content' : 'dark-content'} />
    {fullscreen && <FullscreenHeader nearby={nearby} signing={signing} exitPlacement={exitPlacement} caller={caller}
      disabled={disabled} onReturn={onReturn} onOverview={onOverview} />}
    {!fullscreen && <Header nearby={nearby} title={overview ? 'Hypergolic' : focused?.title ?? 'Hypergolic'} identity={identity} disabled={disabled}
      caller={caller} onReturn={onReturn} compact={compact} wallpaper={home} menuAnchor={menuAnchor} onSettings={onSettings} onHome={onHome}
      focusedId={activeCard?.id} onAudioOpen={onAudioOpen} onOverview={compact ? onOverview : undefined} onMenu={compact ? onMenu : undefined} />}
    {!fullscreen && signing}
  </>;
}
