import {useState} from 'react';
import {StyleSheet, Text, View} from 'react-native';
import {Image} from 'expo-image';
import {compactPublisher} from '../security/public-identity';
import {useReviewPerson, type ReviewOrigin} from './useReviewPerson';
import {useShellStyles, type ShellPalette, type ShellFonts} from './theme';

export function ProfileIntentHeading({pubkey, target, origin}: {
  pubkey: string; target: string; origin: ReviewOrigin;
}) {
  const {styles} = useShellStyles(createStyles);
  const person = useReviewPerson(pubkey, {origin, avatar: true})?.person;
  const [failedImage, setFailedImage] = useState<string>();
  const title = person?.name ? `View ${person.name}’s profile?` : 'View this profile?';
  const initial = Array.from(person?.name ?? '')[0]?.toLocaleUpperCase() || '·';
  return <View style={styles.identity}>
    <View accessible={false} accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={styles.portrait}>
      {person?.avatar && person.avatar !== failedImage
        ? <Image source={{uri: person.avatar}} style={StyleSheet.absoluteFill} contentFit="cover" autoplay={false}
            cachePolicy="none" onError={() => setFailedImage(person.avatar)}/>
        : <Text style={styles.initial}>{initial}</Text>}
    </View>
    <View style={styles.copy}>
      <Text accessibilityRole="header" style={styles.heading}>{title}</Text>
      {person?.saved && <Text style={styles.destination}>Saved name</Text>}
      <Text style={styles.destination}>{compactPublisher(pubkey)} · Open in {target}</Text>
    </View>
  </View>;
}

const createStyles = (colors: ShellPalette, fonts: ShellFonts) => StyleSheet.create({
  identity: {flexDirection: 'row', alignItems: 'center', gap: 14},
  portrait: {width: 56, height: 56, borderRadius: 28, overflow: 'hidden', backgroundColor: colors.raised, justifyContent: 'center', alignItems: 'center'},
  initial: {fontFamily: fonts.display, fontSize: 28, color: colors.accent},
  copy: {flex: 1, gap: 4},
  heading: {fontFamily: fonts.display, fontSize: 28, color: colors.text},
  destination: {fontFamily: fonts.body, fontSize: 15, color: colors.muted},
});
