import {useContext, useEffect, useState} from 'react';
import {AppState, StyleSheet, Text, View} from 'react-native';
import {Image} from 'expo-image';
import {compactPublisher} from '../security/public-identity';
import type {NativeRegistration} from '../runtime/capability-protocol';
import {OwnerContext} from './IdentityOwnerContext';
import {readReviewPerson, type ReviewPerson} from './profile-review-person';
import {useShellStyles, type ShellPalette, type ShellFonts} from './theme';

export function ProfileIntentHeading({pubkey, target, origin}: {
  pubkey: string; target: string; origin: Pick<NativeRegistration, 'user'|'epoch'>;
}) {
  const {styles} = useShellStyles(createStyles);
  const owner = useContext(OwnerContext);
  const [resolved, setResolved] = useState<{owner: typeof owner; pubkey: string; epoch: number; person: ReviewPerson}>();
  const [failedImage, setFailedImage] = useState<string>();
  useEffect(() => {
    const media = owner?.launchReviewMedia;
    if (!owner || !media || AppState.currentState !== 'active') return;
    const authority = owner.transition.sessionAuthority();
    if (authority.user !== origin.user || authority.epoch !== origin.epoch) return;
    const controller = new AbortController();
    const cancel = () => {controller.abort(); setResolved(undefined);};
    const release = owner.transition.subscribe(() => {try {authority.assertActive();} catch {cancel();}});
    const app = AppState.addEventListener('change', next => {if (next !== 'active') cancel();});
    void readReviewPerson(pubkey, media, controller.signal, authority.assertActive,
      person => setResolved({owner, pubkey, epoch: origin.epoch, person})).catch(() => undefined);
    return () => {controller.abort(); app.remove(); release();};
  }, [owner, pubkey, origin.user, origin.epoch]);
  const person = resolved && resolved.owner === owner && resolved.pubkey === pubkey && resolved.epoch === origin.epoch ? resolved.person : undefined;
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
      <Text style={styles.destination}>{person?.name ? `Open in ${target}` : `${compactPublisher(pubkey)} · Open in ${target}`}</Text>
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
