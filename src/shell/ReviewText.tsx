import {useState} from 'react';
import {StyleSheet, Text, View, type StyleProp, type TextStyle} from 'react-native';
import {ShellPressable as Pressable} from './ShellPressable';
import {reviewTextPage} from './review-text-page';
import {useShellStyles, type ShellPalette, type ShellFonts} from './theme';

/** Exact text in pages, so long content can always be read to its end. */
export function ReviewText({text, style, testID, format}: {text: string; style: StyleProp<TextStyle>; testID?: string; format?: 'json'}) {
  const { styles } = useShellStyles(createStyles);
  const [page, setPage] = useState(0);
  const current = reviewTextPage(text, page, format);
  return <View>
    {current.count > 1 && <View style={styles.controls}>
      <Pressable accessibilityRole="button" disabled={current.index === 0} onPress={() => setPage(current.index - 1)} style={styles.control}>
        <Text style={styles.label}>Previous page</Text>
      </Pressable>
      <Text accessibilityLiveRegion="polite" style={styles.position}>Page {current.index + 1} of {current.count}</Text>
      <Pressable accessibilityRole="button" disabled={current.index + 1 === current.count} onPress={() => setPage(current.index + 1)} style={styles.control}>
        <Text style={styles.label}>Next page</Text>
      </Pressable>
    </View>}
    <Text testID={testID} selectable style={style}>{current.text}</Text>
  </View>;
}
const createStyles = (colors: ShellPalette, fonts: ShellFonts) => StyleSheet.create({
  controls: {flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8},
  control: { alignSelf: 'flex-start', minHeight: 44, justifyContent: 'center', marginTop: 8 },
  label: { fontFamily: fonts.strong, color: colors.accent, fontSize: 14 },
  position: { fontFamily: fonts.body, color: colors.text, fontSize: 17, lineHeight: 25 },
});
