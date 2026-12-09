import { StyleSheet, Text, View, useWindowDimensions, type ViewInstance } from 'react-native';
import { ShellPressable as Pressable } from './ShellPressable';
import { Image, type ImageProps } from 'expo-image';
import { useState, type Ref } from 'react';
import { useShellStyles, type ShellPalette, type ShellFonts } from './theme';

/** Supplied by the trusted identity service. This component never resolves profile URLs. */
export interface ShellIdentity { npub: string; avatar?: ImageProps['source']; avatarKey?: string }
interface Props {
  caller?: string; onReturn?(): void;
  title: string; identity?: ShellIdentity; compact?: boolean; wallpaper?: boolean; disabled?: boolean;
  onSettings(): void; onHome?(): void; onOverview?(): void; onMenu?(): void; menuAnchor?: Ref<ViewInstance>;
}

function Avatar({ identity }: { identity: ShellIdentity }) {
  const { styles } = useShellStyles(createStyles);
  const [failedSource, setFailedSource] = useState<ImageProps['source'] | null>(null);
  return identity.avatar && identity.avatar !== failedSource
    ? <Image source={identity.avatar} style={styles.avatar} cachePolicy="none" autoplay={false} onError={() => setFailedSource(identity.avatar ?? null)} accessible={false} />
    : <View style={styles.avatar} accessible={false}><Text style={styles.avatarText}>{identity.npub.slice(-2).toUpperCase()}</Text></View>;
}

function NavigationButton({ onPress, home, compact, showLabel, disabled }: {
  onPress: Props['onHome']; home: boolean; compact: boolean; showLabel: boolean; disabled: boolean;
}) {
  const { styles } = useShellStyles(createStyles);
  const mark = require('../../assets/brand/hypergolic-logo.png');
  if (!onPress) return <Image source={mark} style={styles.logo} contentFit="contain" accessibilityLabel="Hypergolic" />;
  const labeled = home && showLabel;
  return <Pressable testID={home ? 'shell-home-button' : 'shell-overview'} accessibilityRole="button"
    accessibilityLabel={home ? 'Home' : 'All napplets'} disabled={disabled} onPress={onPress}
    style={labeled ? styles.homeButton : styles.iconButton}>
    <Image source={mark} style={compact || !home ? styles.compactLogo : styles.logo} contentFit="contain" accessible={false} />
    {labeled && <Text style={styles.homeLabel}>Home</Text>}
  </Pressable>;
}

function AccountSettingsButton({ identity, compact, disabled, onPress }: {
  identity: ShellIdentity | undefined; compact: boolean; disabled: boolean; onPress(): void;
}) {
  const { styles } = useShellStyles(createStyles);
  return <Pressable accessibilityRole="button" accessibilityLabel={identity ? `Settings for ${identity.npub}` : 'Settings'} disabled={disabled} onPress={onPress} testID="shell-settings" style={({ pressed }) => [compact ? styles.iconButton : styles.settings, pressed && styles.pressed]}>
  {identity ? <Avatar key={`${identity.npub}:${identity.avatarKey ?? ''}`} identity={identity} /> : <View style={styles.settingsMark} accessible={false}><View style={styles.settingsDot} /></View>}
  {!compact && <View style={styles.identityCopy}><Text style={styles.identity}>Settings</Text>
    {identity && <Text numberOfLines={1} style={styles.npub}>{identity.npub.slice(0, 8)}…{identity.npub.slice(-4)}</Text>}</View>}
</Pressable>;
}

function HeaderTitle({title, showWordmark, onMenu, menuAnchor, disabled}: {
  title: string; showWordmark: boolean; onMenu: Props['onMenu']; menuAnchor: Props['menuAnchor']; disabled: boolean;
}) {
  const {styles} = useShellStyles(createStyles);
  if (!onMenu) return <Text accessibilityRole="header" accessibilityLabel={title} testID="focused-napplet-name"
    numberOfLines={1} style={[styles.title, showWordmark && styles.overviewBrand]}>{title}</Text>;
  return <View style={styles.focusedTitle}>
    <Text accessibilityRole="header" accessibilityLabel={title} numberOfLines={1} style={styles.compactTitle} testID="focused-napplet-name">{title}</Text>
    <Text accessible={false} importantForAccessibility="no" style={styles.menuChevron}>⌄</Text>
    <Pressable ref={menuAnchor} accessibilityRole="button" accessibilityLabel={`Options for ${title}`} disabled={disabled}
      onPress={onMenu} testID="shell-napplet-menu" style={styles.menuTarget} />
  </View>;
}

function headerLayout(compact: boolean, wallpaper: boolean, returning: boolean, hasHome: boolean, fontScale: number) {
  const large = fontScale > 1.25;
  const separateReturn = returning && large;
  const showWordmark = !compact && !wallpaper;
  return {
    separateReturn, showWordmark,
    hideOverviewWordmark: showWordmark && hasHome && large,
    showHomeLabel: !wallpaper && (!returning || separateReturn),
  };
}

export function Header({ caller, onReturn, title, identity, compact = false, wallpaper = false, disabled = false, onSettings, onHome, onOverview, onMenu, menuAnchor }: Props) {
  const { styles } = useShellStyles(createStyles);
  const { fontScale } = useWindowDimensions();
  const canReturn = compact && caller && onReturn;
  const { separateReturn, showWordmark, hideOverviewWordmark, showHomeLabel } = headerLayout(compact, wallpaper, Boolean(canReturn), Boolean(onHome), fontScale);
  const returnButton = canReturn && <Pressable testID="shell-intent-return" accessibilityRole="button" accessibilityLabel={`Back to ${caller}`} disabled={disabled}
    onPress={onReturn} style={[styles.caller, !separateReturn && styles.inlineCaller]}><Text numberOfLines={separateReturn ? 2 : 1} style={styles.callerLabel}>‹ Back to {caller}</Text></Pressable>;
  return (
    <View testID="shell-header" style={compact ? styles.compact : undefined}>
      {separateReturn && returnButton}
      <View style={[styles.header, compact && styles.compactRow, hideOverviewWordmark && styles.spread]}>
        {!separateReturn && returnButton}
        <NavigationButton onPress={onHome ?? onOverview} home={Boolean(onHome)} compact={compact}
          showLabel={showHomeLabel} disabled={disabled} />
        {!hideOverviewWordmark && <HeaderTitle title={title} showWordmark={showWordmark} onMenu={onMenu} menuAnchor={menuAnchor} disabled={disabled} />}
        <AccountSettingsButton identity={identity} compact={compact} disabled={disabled} onPress={onSettings} />
      </View>
    </View>
  );
}

const createStyles = (colors: ShellPalette, fonts: ShellFonts) => StyleSheet.create({
  header: { minHeight: 64, paddingHorizontal: 14, paddingVertical: 8, flexDirection: 'row', alignItems: 'center', gap: 7 },
  spread: { justifyContent: 'space-between' },
  compact: { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border, backgroundColor: colors.background },
  compactRow: { minHeight: 44, paddingHorizontal: 6, paddingVertical: 0, gap: 4 },
  caller: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 10 }, inlineCaller: { maxWidth: '43%' },
  callerLabel: { fontFamily: fonts.medium, fontSize: 15, color: colors.accent },
  compactLogo: { width: 24, height: 24 },
  iconButton: { minHeight: 44, justifyContent: 'center', alignItems: 'center', borderRadius: 12 },
  homeButton: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 8, borderRadius: 12, backgroundColor: colors.surface },
  homeLabel: { fontFamily: fonts.medium, color: colors.accent, fontSize: 16 },
  focusedTitle: { flex: 1, minWidth: 0, minHeight: 36, borderRadius: 12, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', backgroundColor: colors.surface },
  compactTitle: { fontFamily: fonts.strong, flexShrink: 1, marginHorizontal: 6, fontSize: 16, color: colors.text },
  menuTarget: { ...StyleSheet.absoluteFill, minHeight: 44, top: -4 },
  menuChevron: { fontFamily: fonts.strong, fontSize: 16, marginRight: 6, color: colors.muted },
  logo: { width: 30, height: 30 },
  title: { fontFamily: fonts.strong, flex: 1, fontSize: 18, color: colors.text },
  overviewBrand: { textAlign: 'center' },
  settings: { maxWidth: '49%', paddingHorizontal: 8, paddingVertical: 4, flexDirection: 'row', gap: 8, alignItems: 'center', borderRadius: 14, backgroundColor: colors.surface },
  pressed: { backgroundColor: colors.raised },
  identityCopy: { flexShrink: 1 },
  identity: { fontFamily: fonts.medium, color: colors.text, fontSize: 15 },
  npub: { fontFamily: fonts.mono, color: colors.muted, fontSize: 11 },
  avatar: { width: 28, height: 28, borderRadius: 14, backgroundColor: colors.raised, alignItems: 'center', justifyContent: 'center' },
  avatarText: { fontFamily: fonts.strong, fontSize: 11, color: colors.text },
  settingsMark: { width: 24, height: 24, borderWidth: 1.5, borderColor: colors.muted, borderRadius: 8, alignItems: 'center', justifyContent: 'center' },
  settingsDot: { width: 8, height: 8, borderWidth: 1.5, borderColor: colors.muted, borderRadius: 4 },
});
