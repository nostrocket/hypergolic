import { reviewStyles } from './review-styles';
import {useEffect, useState, useSyncExternalStore} from 'react';
import {AppState, ScrollView, StyleSheet, Text, View} from 'react-native';
import {SafeAreaView} from 'react-native-safe-area-context';
import {neighborReview} from '../neighbor/management-review';
import type {WorkspaceController} from '../storage/workspace-controller';
import type {ReviewSlot} from './review-slot';
import {SettingsPrimary, SettingsRoomHeader} from './SettingsRoom';
import {ShellModal} from './ShellModal';
import {ShellPressable} from './ShellPressable';
import {usePermissionClaim, useReviewControl} from './useReviewControl';
import {useShellStyles, type ShellPalette, type ShellFonts} from './theme';

type Item = NonNullable<ReturnType<typeof neighborReview.snapshot>>;
export function NeighborReview({slot, workspace, blocked}: {slot?: ReviewSlot; workspace: WorkspaceController; blocked: boolean}) {
  const item = useSyncExternalStore(neighborReview.subscribe, neighborReview.snapshot);
  const state = useSyncExternalStore(workspace.subscribe, workspace.getSnapshot).workspace;
  const eligible = item && !blocked && !state.overview && !state.home && state.focusedId === item.origin.sessionId;
  const shown = usePermissionClaim(slot, 'neighbor', eligible ? item : null);
  useEffect(() => {
    if (!item) return;
    if (!eligible) { item.finish(null); return; }
    const sub = AppState.addEventListener('change', next => { if (next !== 'active') item.finish(null); });
    return () => sub.remove();
  }, [item, eligible]);
  if (!slot || !shown || !item) return null;
  return <Choice key={item.id} item={item} slot={slot} />;
}

function Choice({item, slot}: {item: Item; slot: ReviewSlot}) {
  const {styles} = useShellStyles(createStyles);
  const control = useReviewControl(item.id);
  const [selected, setSelected] = useState(() => new Set(item.choices?.flatMap(choice => choice.selected ? [choice.id] : [])));
  const cancel = () => item.finish(null);
  function toggle(id: string) {
    setSelected(previous => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }
  function accept() {
    if (control.ready && slot.owns('neighbor', item.id)) item.finish([...selected]);
  }
  return <ShellModal visible animationType="slide" presentationStyle="pageSheet" onShow={control.onShow} onRequestClose={cancel}>
    <SafeAreaView style={styles.screen} onAccessibilityEscape={cancel}>
      <SettingsRoomHeader title={item.title} onBack={cancel} />
      <ScrollView contentContainerStyle={styles.content}>
        <View style={styles.summary}>
          <Text style={styles.label}>Requested by {item.app}</Text>
          <Text style={styles.text}>{item.description}</Text>
        </View>
        {item.choices?.map(choice => <ShellPressable key={choice.id} accessibilityRole="checkbox"
          accessibilityState={{checked: selected.has(choice.id)}} onPress={() => toggle(choice.id)} style={[styles.peer, selected.has(choice.id) && styles.selected]}>
          <Text style={[styles.text, styles.name]}>{choice.name}</Text><Text style={styles.check}>{selected.has(choice.id) ? '✓' : ''}</Text>
        </ShellPressable>)}
        <SettingsPrimary label={item.action} testID="neighbor-review-approve"
          disabled={!control.ready || (!!item.choices && !selected.size)} onPress={accept} />
        <ShellPressable accessibilityRole="button" testID="neighbor-review-cancel" onPress={cancel} style={styles.secondary}>
          <Text style={styles.secondaryText}>Cancel</Text>
        </ShellPressable>
      </ScrollView>
    </SafeAreaView>
  </ShellModal>;
}
const createStyles = (colors: ShellPalette, fonts: ShellFonts) => StyleSheet.create({
  ...reviewStyles(colors, fonts),
  screen: { flex: 1, backgroundColor: colors.background },
  content: { padding: 20, gap: 12 },
  peer: { minHeight: 50, padding: 14, flexDirection: 'row', gap: 12, alignItems: 'center', backgroundColor: colors.surface, borderRadius: 12, borderWidth: 1, borderColor: colors.border },
  selected: { borderColor: colors.accent, backgroundColor: colors.raised },
  name: { flex: 1 },
  check: { color: colors.accent, fontFamily: fonts.strong, fontSize: 18 },
});
