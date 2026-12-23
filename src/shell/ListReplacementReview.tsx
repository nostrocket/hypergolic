import {useState} from 'react';
import {StyleSheet, Text, View} from 'react-native';
import type {ListReplacement} from '../lists/list-replacement';
import {listReplacementCopy, type ListGroup} from './list-replacement-copy';
import {ReviewText} from './ReviewText';
import {signingReviewText} from './review-text-page';
import {ShellPressable as Pressable} from './ShellPressable';
import {useShellStyles, type ShellPalette, type ShellFonts} from './theme';

function Group({group}: {group: ListGroup}) {
  const {styles} = useShellStyles(createStyles);
  const [open, setOpen] = useState(false);
  return <View style={styles.group}>
    <Text style={styles.label}>{group.title}</Text>
    {open ? <ReviewText text={group.all} style={styles.entries}/> : <Text selectable style={styles.entries}>{signingReviewText(group.preview)}</Text>}
    {group.rest > 0 && <Pressable accessibilityRole="button" accessibilityState={{expanded: open}} onPress={() => setOpen(value => !value)} style={styles.toggle}>
      <Text style={styles.toggleText}>{open ? 'Show fewer' : `Show ${group.rest} more`}</Text>
    </Pressable>}
  </View>;
}

export function ListConfirmation({title, detail, label, testID, confirmed, busy, onChange}: {
  title: string; detail?: string; label: string; testID: string; confirmed: boolean; busy: boolean; onChange(): void;
}) {
  const {styles} = useShellStyles(createStyles);
  return <View style={styles.confirm}>
    <Text accessibilityRole="header" style={styles.title}>{title}</Text>
    {detail && <Text style={styles.text}>{detail}</Text>}
    <Pressable accessibilityRole="checkbox" accessibilityState={{checked: confirmed}} disabled={busy} testID={testID} onPress={onChange} style={styles.toggle}>
      <Text style={styles.toggleText}>{confirmed ? '✓ ' : '□ '}{label}</Text>
    </Pressable>
  </View>;
}

/** Shows what replacing a whole follow or relay list would take away. */
export function ListReplacementReview({replacement, confirmed, busy, onChange}: {
  replacement: ListReplacement; confirmed: boolean; busy: boolean; onChange(): void;
}) {
  const {styles} = useShellStyles(createStyles);
  const {summary, groups, confirm} = listReplacementCopy(replacement);
  return <View testID="approval-list-change" style={styles.group}>
    <Text accessibilityLiveRegion="polite" style={styles.text}>{summary}</Text>
    {groups.map(group => <Group key={group.title} group={group}/>)}
    {confirm && <ListConfirmation {...confirm} testID="confirm-list-change" confirmed={confirmed} busy={busy} onChange={onChange}/>}
  </View>;
}

const createStyles = (colors: ShellPalette, fonts: ShellFonts) => StyleSheet.create({
  group: {gap: 8},
  confirm: {gap: 8, padding: 14, borderRadius: 12, borderWidth: 1, borderColor: colors.accent, backgroundColor: colors.raised},
  title: {fontFamily: fonts.strong, color: colors.text, fontSize: 20},
  text: {fontFamily: fonts.body, color: colors.text, fontSize: 17, lineHeight: 25},
  label: {fontFamily: fonts.medium, color: colors.muted, fontSize: 15},
  entries: {fontFamily: fonts.mono, color: colors.text, fontSize: 13, lineHeight: 20},
  toggle: {alignSelf: 'flex-start', minHeight: 44, justifyContent: 'center'},
  toggleText: {fontFamily: fonts.strong, color: colors.accent, fontSize: 14},
});
