import {StyleSheet, Text, View} from 'react-native';
import type {SavedDataOffer} from '../storage/version-data';
import {formatBytes} from './nearby-model';
import {ShellPressable} from './ShellPressable';
import {useShellStyles, type ShellFonts, type ShellPalette} from './theme';

const amount = (bytes: number) => bytes ? formatBytes(bytes) : 'Nothing saved';

/** Asks which saved data to use. The latest data is chosen until the person picks the other copy. */
export function SavedDataChoice({offer, updating, ownData, onChange}: {
  offer: SavedDataOffer; updating: boolean; ownData: boolean; onChange(ownData: boolean): void;
}) {
  const {styles} = useShellStyles(createStyles);
  const {bytes, ownBytes} = offer;
  const choices = [
    {own: false, name: 'Use my latest data', detail: amount(bytes) + (updating ? ' in your current version' : ' from the version you used before')},
    ownBytes || updating
      ? {own: true, name: 'Use the older data', detail: formatBytes(ownBytes) + ' left from when you last used this version'}
      : {own: true, name: 'Start empty', detail: 'The other version keeps its data'},
  ];
  return <View style={styles.group}>
    <Text accessibilityRole="header" style={styles.title}>Which saved data?</Text>
    <View accessibilityRole="radiogroup" style={styles.group}>
      {choices.map(({own, name, detail}) => {
        const selected = own === ownData;
        return <ShellPressable key={name} testID={own ? 'saved-data-own' : 'saved-data-latest'} accessibilityRole="radio"
          accessibilityLabel={name + '. ' + detail} accessibilityState={{checked: selected}} onPress={() => onChange(own)}
          style={[styles.choice, selected && styles.chosen]}>
          <View style={[styles.dot, selected && styles.dotChosen]}/>
          <View style={styles.copy}><Text style={styles.name}>{name}</Text><Text style={styles.detail}>{detail}</Text></View>
        </ShellPressable>;
      })}
    </View>
    {!!ownBytes && <Text style={styles.detail}>Hypergolic keeps the copy you don’t choose.</Text>}
  </View>;
}

const createStyles = (colors: ShellPalette, fonts: ShellFonts) => StyleSheet.create({
  group: {gap: 10},
  title: {fontFamily: fonts.strong, color: colors.text, fontSize: 18},
  choice: {flexDirection: 'row', alignItems: 'center', gap: 14, padding: 14, minHeight: 56, borderRadius: 12, borderWidth: 1, borderColor: colors.border},
  chosen: {borderColor: colors.accent, backgroundColor: colors.raised},
  dot: {width: 20, height: 20, borderRadius: 10, borderWidth: 2, borderColor: colors.muted},
  dotChosen: {borderWidth: 6, borderColor: colors.accent},
  copy: {flex: 1, gap: 2},
  name: {fontFamily: fonts.strong, color: colors.text, fontSize: 16},
  detail: {fontFamily: fonts.body, color: colors.muted, fontSize: 15, lineHeight: 21},
});
