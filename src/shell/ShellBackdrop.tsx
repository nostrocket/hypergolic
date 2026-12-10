import launchSky from '../../assets/shell/launch-sky.json';
import { Image } from 'expo-image';
import { StyleSheet, View } from 'react-native';
import { useShellStyles, type ShellPalette } from './theme';

type Mood = 'home' | 'shelf' | 'running';
const launchPhoto = {
  dark: require('../../assets/shell/launch-night.jpg'),
  light: require('../../assets/shell/launch-morning.jpg'),
};

/** Keep the real launch site and the end of its ignition trail inside short headers. */
export function LaunchHorizon() {
  const { styles, isDark } = useShellStyles(createStyles);
  return <Image cachePolicy="none" source={launchPhoto[isDark ? 'dark' : 'light']} style={styles.launchHorizon}
    contentFit="cover" contentPosition="bottom" transition={0} accessible={false} />;
}

export function WorkspaceBackdrop({ home, overview }: { home: boolean; overview: boolean }) {
  return <ShellBackdrop mood={home ? 'home' : overview ? 'shelf' : 'running'} />;
}

/** Static light carries the visual identity without motion, blur or guest compositing. */
export function ShellBackdrop({ mood = 'shelf' }: { mood?: Mood }) {
  const { styles, isDark } = useShellStyles(createStyles);
  return <View pointerEvents="none" accessible={false} accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
    style={[styles.backdrop, mood === 'home' && { backgroundColor: isDark ? launchSky.night : launchSky.morning }]}>
    {mood === 'home' && <Image cachePolicy="none" source={launchPhoto[isDark ? 'dark' : 'light']} style={StyleSheet.absoluteFill} contentFit="fill" transition={0} accessible={false} />}
  </View>;
}

const createStyles = (colors: ShellPalette) => StyleSheet.create({
  launchHorizon: { width: '100%', height: 84, backgroundColor: colors.surface },
  backdrop: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, overflow: 'hidden', backgroundColor: colors.background },
});
