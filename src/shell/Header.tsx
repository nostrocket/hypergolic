import { type Ref } from 'react';
import { StyleSheet, Text, View, useWindowDimensions, type ViewInstance } from 'react-native';
import { Image } from 'expo-image';
import { ShellPressable as Pressable } from './ShellPressable';
import { ShellAvatar, type ShellIdentity } from './ShellAvatar';
import { useShellStyles, type ShellPalette, type ShellFonts } from './theme';

export type { ShellIdentity } from './ShellAvatar';
interface Props {
  caller?: string; onReturn?(): void;
  title: string; identity?: ShellIdentity; compact?: boolean; wallpaper?: boolean; disabled?: boolean;
  onSettings(): void; onHome?(): void; onOverview?(): void; onMenu?(): void; menuAnchor?: Ref<ViewInstance>;
}

type Surface = 'home' | 'running' | 'overview';
const avatarSize = { home: 36, running: 26, overview: 28 };

function NavigationButton({ onPress, home, surface, disabled }: {
  onPress: Props['onHome']; home: boolean; surface: Surface; disabled: boolean;
}) {
  const { styles } = useShellStyles(createStyles);
  const mark = require('../../assets/brand/hypergolic-logo.png');
  if (!onPress) return <Image source={mark} style={styles.logo} contentFit="contain" accessibilityLabel="Hypergolic" />;
  const labeled = home && surface === 'overview';
  return <Pressable testID={home ? 'shell-home-button' : 'shell-overview'} accessibilityRole="button"
    accessibilityLabel={home ? 'Home' : 'All napplets'} disabled={disabled} onPress={onPress}
    style={labeled ? styles.homeButton : styles.iconButton}>
    <Image source={mark} style={surface === 'running' ? styles.compactLogo : styles.logo} contentFit="contain" accessible={false} />
    {labeled && <Text style={styles.homeLabel}>Home</Text>}
  </Pressable>;
}

function AccountSettingsButton({ identity, surface, disabled, onPress }: {
  identity: ShellIdentity | undefined; surface: Surface; disabled: boolean; onPress(): void;
}) {
  const { styles } = useShellStyles(createStyles, surface === 'home');
  const name = identity?.keyLabel || identity?.displayName;
  return <Pressable accessibilityRole="button" accessibilityLabel={identity ? `Settings for ${identity.npub}` : 'Settings'}
    accessibilityValue={name ? { text: name } : undefined} disabled={disabled} onPress={onPress} testID="shell-settings" style={styles[surface]}>
    {surface === 'home' && name && <Text numberOfLines={1} style={styles.accountName}>{name}</Text>}
    {identity ? <ShellAvatar key={`${identity.npub}:${identity.avatarKey ?? ''}`} identity={identity} size={avatarSize[surface]} />
      : <View style={styles.settingsMark} accessible={false}><View style={styles.settingsDot} /></View>}
    {surface === 'overview' && <View style={styles.identityCopy}><Text style={styles.identity}>Settings</Text>
      {identity && <Text numberOfLines={1} style={styles.npub}>{identity.npub.slice(0, 8)}…{identity.npub.slice(-4)}</Text>}</View>}
  </Pressable>;
}

function HeaderTitle({title, showWordmark, onMenu, menuAnchor, disabled}: {
  title: string; showWordmark: boolean; onMenu: Props['onMenu']; menuAnchor: Props['menuAnchor']; disabled: boolean;
}) {
  const { styles } = useShellStyles(createStyles);
  if (!onMenu) return <Text accessibilityRole="header" accessibilityLabel={title} testID="focused-napplet-name"
    numberOfLines={1} style={[styles.title, showWordmark && styles.overviewBrand]}>{title}</Text>;
  return <View style={styles.focusedTitle}>
    <Text accessibilityRole="header" accessibilityLabel={title} numberOfLines={1} style={styles.compactTitle} testID="focused-napplet-name">{title}</Text>
    <View importantForAccessibility="no-hide-descendants" accessibilityElementsHidden style={styles.menuDots}>
      <View style={styles.dot} /><View style={styles.dot} /><View style={styles.dot} />
    </View>
    <Pressable ref={menuAnchor} accessibilityRole="button" accessibilityLabel={`Options for ${title}`} disabled={disabled}
      onPress={onMenu} testID="shell-napplet-menu" style={StyleSheet.absoluteFill} />
  </View>;
}

function headerLayout(compact: boolean, wallpaper: boolean, large: boolean, returning: boolean, hasHome: boolean) {
  const surface: Surface = wallpaper ? 'home' : compact ? 'running' : 'overview';
  return { surface, separateReturn: returning && large, hideWordmark: surface === 'overview' && hasHome && large };
}

export function Header({ caller, onReturn, title, identity, compact = false, wallpaper = false, disabled = false, onSettings, onHome, onOverview, onMenu, menuAnchor }: Props) {
  const { styles } = useShellStyles(createStyles, wallpaper);
  const { fontScale } = useWindowDimensions();
  const canReturn = compact && caller && onReturn;
  const {surface, separateReturn, hideWordmark} = headerLayout(compact, wallpaper, fontScale > 1.25, Boolean(canReturn), Boolean(onHome));
  const returnButton = canReturn && <Pressable testID="shell-intent-return" accessibilityRole="button" accessibilityLabel={`Back to ${caller}`} disabled={disabled}
    onPress={onReturn} style={[styles.caller, !separateReturn && styles.inlineCaller]}><Text numberOfLines={separateReturn ? 2 : 1} style={styles.callerLabel}>‹ Back to {caller}</Text></Pressable>;
  return (
    <View testID="shell-header" style={compact ? styles.compact : undefined}>
      {separateReturn && returnButton}
      <View style={[styles.header, compact && styles.compactRow, hideWordmark && styles.spread]}>
        {!separateReturn && returnButton}
        <NavigationButton onPress={onHome ?? onOverview} home={Boolean(onHome)} surface={surface} disabled={disabled} />
        {!hideWordmark && <HeaderTitle title={title} showWordmark={surface === 'overview'} onMenu={onMenu} menuAnchor={menuAnchor} disabled={disabled} />}
        <AccountSettingsButton identity={identity} surface={surface} disabled={disabled} onPress={onSettings} />
      </View>
    </View>
  );
}

const createStyles = (colors: ShellPalette, fonts: ShellFonts) => StyleSheet.create({
  header: { minHeight: 64, paddingHorizontal: 12, paddingVertical: 8, flexDirection: 'row', alignItems: 'center', gap: 4 },
  spread: { justifyContent: 'space-between' },
  compact: { backgroundColor: colors.background },
  compactRow: { minHeight: 44, paddingHorizontal: 6, paddingVertical: 0 },
  caller: { justifyContent: 'center', paddingHorizontal: 10 }, inlineCaller: { maxWidth: '43%' },
  callerLabel: { fontFamily: fonts.medium, fontSize: 15, color: colors.accent },
  compactLogo: { width: 24, height: 24 },
  iconButton: { justifyContent: 'center', alignItems: 'center' },
  homeButton: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 8, borderRadius: 12, backgroundColor: colors.surface },
  homeLabel: { fontFamily: fonts.medium, color: colors.accent, fontSize: 16 },
  focusedTitle: { flex: 1, minWidth: 0, alignSelf: 'stretch', flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 5 },
  compactTitle: { fontFamily: fonts.medium, flexShrink: 1, fontSize: 15, color: colors.muted },
  menuDots: { flexDirection: 'row', gap: 2, alignItems: 'center' },
  dot: { width: 2, height: 2, borderRadius: 1, backgroundColor: colors.muted },
  logo: { width: 28, height: 28 },
  title: { fontFamily: fonts.strong, flex: 1, fontSize: 18, color: colors.text },
  overviewBrand: { textAlign: 'center' },
  home: { maxWidth: '50%', paddingHorizontal: 6, gap: 9, flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end' },
  accountName: { flexShrink: 1, fontFamily: fonts.medium, fontSize: 15, color: colors.text },
  running: { justifyContent: 'center', alignItems: 'center' },
  overview: { maxWidth: '49%', paddingHorizontal: 8, paddingVertical: 4, flexDirection: 'row', gap: 8, alignItems: 'center', borderRadius: 14, backgroundColor: colors.surface },
  identityCopy: { flexShrink: 1 },
  identity: { fontFamily: fonts.medium, color: colors.text, fontSize: 15 },
  npub: { fontFamily: fonts.mono, color: colors.muted, fontSize: 11 },
  settingsMark: { width: 24, height: 24, borderWidth: 1.5, borderColor: colors.muted, borderRadius: 8, alignItems: 'center', justifyContent: 'center' },
  settingsDot: { width: 8, height: 8, borderWidth: 1.5, borderColor: colors.muted, borderRadius: 4 },
});
