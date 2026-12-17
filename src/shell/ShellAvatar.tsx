import { useState } from 'react';
import { Image, type ImageProps } from 'expo-image';
import { StyleSheet, Text, View } from 'react-native';
import { useShellStyles, type ShellFonts, type ShellPalette } from './theme';

/** Selected by the trusted identity service. Shell views never resolve profile URLs. */
export interface ShellIdentity {
  npub: string;
  keyLabel?: string;
  displayName?: string;
  savedName?: boolean;
  avatar?: ImageProps['source'];
  avatarKey?: string;
}

export function ShellAvatar({ identity, size }: { identity: ShellIdentity; size: number }) {
  const { styles } = useShellStyles(createStyles);
  const [failedSource, setFailedSource] = useState<ImageProps['source'] | null>(null);
  const shape = { width: size, height: size, borderRadius: size / 2 };
  if (identity.avatar && identity.avatar !== failedSource) {
    return <Image source={identity.avatar} style={shape} contentFit="cover" recyclingKey={identity.avatarKey ?? identity.npub}
      cachePolicy="none" autoplay={false} onError={() => setFailedSource(identity.avatar ?? null)} accessible={false} />;
  }
  return <View style={[styles.fallback, shape]} accessible={false}>
    <Text accessible={false} allowFontScaling={false} style={[styles.initials, { fontSize: size * 0.4 }]}>{identity.npub.slice(-2).toUpperCase()}</Text>
  </View>;
}

const createStyles = (colors: ShellPalette, fonts: ShellFonts) => StyleSheet.create({
  fallback: { backgroundColor: colors.raised, alignItems: 'center', justifyContent: 'center' },
  initials: { fontFamily: fonts.strong, color: colors.text },
});
