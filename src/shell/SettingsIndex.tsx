import { StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import {ShellAvatar, type ShellIdentity} from './ShellAvatar';
import { buildInfo, developerToolsEnabled } from '../config/build-info';
import { connectionLinks, roomTitles, settingsLinks, type RoomLink, type SettingsRoom } from './settings-directory';
import { ShellPressable } from './ShellPressable';
import { useShellStyles, type ShellPalette, type ShellFonts } from './theme';

type OpenRoom = (room: SettingsRoom) => void;

function RoomLinks({links, open}: {links: readonly RoomLink[]; open: OpenRoom}) {
  const {styles} = useShellStyles(createStyles);
  return <View style={styles.group}>{links.map(({room, detail, accent}, index) =>
    <ShellPressable key={room} accessibilityRole="button" testID={`settings-section-${room}`}
      onPress={() => open(room)} style={[styles.row, index < links.length - 1 && styles.divider]}>
      <View style={styles.label}>
        <Text style={styles.title}>{roomTitles[room]}</Text>
        {detail && <Text style={[styles.detail, accent && styles.accent]}>{detail}</Text>}
      </View>
      <Text accessible={false} importantForAccessibility="no" style={styles.chevron}>›</Text>
    </ShellPressable>)}</View>;
}

export function SettingsIndex({identity, identities, lock, published, open}: {
  identity: ShellIdentity; identities: number; lock: boolean | undefined; published: boolean; open: OpenRoom;
}) {
  const {styles} = useShellStyles(createStyles);
  const {fontScale} = useWindowDimensions();
  const name = identity.displayName || identity.keyLabel;
  const links = settingsLinks({identities, lock, published, developer: developerToolsEnabled, version: buildInfo.version});
  return <>
    <View style={styles.card}>
      <View style={styles.identity}>
        <Text style={styles.eyebrow}>{identity.savedName ? 'Active identity · Saved name' : 'Active identity'}</Text>
        <View style={styles.person}>
          <ShellAvatar key={identity.avatarKey ?? identity.npub} identity={identity} size={48} />
          <View style={styles.label}>
            {name && <Text testID="settings-identity-name" style={styles.name}>{name}</Text>}
            <Text selectable numberOfLines={1} ellipsizeMode="middle" accessibilityLabel={identity.npub}
              testID="settings-full-npub" style={[styles.npub, !name && styles.unnamed, {maxWidth: (name ? 108 : 130) * fontScale}]}>{identity.npub}</Text>
          </View>
        </View>
      </View>
    </View>
    <RoomLinks links={links} open={open} />
  </>;
}

export function ConnectionsIndex({open}: {open: OpenRoom}) {
  return <RoomLinks links={connectionLinks} open={open} />;
}

const createStyles = (colors: ShellPalette, fonts: ShellFonts) => StyleSheet.create({
  card: {borderRadius: 16, backgroundColor: colors.surface},
  identity: {paddingHorizontal: 16, paddingVertical: 14, gap: 6},
  eyebrow: {fontFamily: fonts.medium, fontSize: 14, color: colors.muted},
  person: {flexDirection: 'row', alignItems: 'center', gap: 12},
  name: {fontFamily: fonts.strong, fontSize: 21, color: colors.text},
  npub: {fontFamily: fonts.mono, fontSize: 13, lineHeight: 19, color: colors.muted},
  unnamed: {color: colors.text, fontSize: 16, lineHeight: 22},
  group: {paddingHorizontal: 16, borderRadius: 16, backgroundColor: colors.surface},
  row: {minHeight: 64, paddingVertical: 12, flexDirection: 'row', alignItems: 'center', gap: 12},
  divider: {borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.subtle},
  label: {flex: 1, gap: 2},
  title: {fontFamily: fonts.medium, color: colors.text, fontSize: 18, lineHeight: 22},
  detail: {fontFamily: fonts.body, color: colors.muted, fontSize: 14, lineHeight: 18},
  accent: {fontFamily: fonts.medium, color: colors.accent},
  chevron: {fontFamily: fonts.body, fontSize: 24, lineHeight: 28, color: colors.muted},
});
