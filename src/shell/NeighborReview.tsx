import {useEffect, useState, useSyncExternalStore} from 'react';
import {AppState, ScrollView, StyleSheet, Text} from 'react-native';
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
        <Text style={styles.app}>Requested by {item.app}</Text>
        <Text style={styles.detail}>{item.description}</Text>
        {item.choices?.map(choice => <ShellPressable key={choice.id} accessibilityRole="checkbox"
          accessibilityState={{checked: selected.has(choice.id)}} onPress={() => toggle(choice.id)} style={styles.peer}>
          <Text style={styles.detail}>{choice.name}</Text><Text style={styles.detail}>{selected.has(choice.id) ? '✓' : ''}</Text>
        </ShellPressable>)}
        <SettingsPrimary label={item.action} testID="neighbor-review-approve"
          disabled={!control.ready || (!!item.choices && !selected.size)} onPress={accept} />
        <SettingsPrimary label="Cancel" testID="neighbor-review-cancel" onPress={cancel} />
      </ScrollView>
    </SafeAreaView>
  </ShellModal>;
}
const createStyles = (c: ShellPalette, f: ShellFonts) => StyleSheet.create({
  screen: {flex: 1, backgroundColor: c.background}, content: {padding: 24, gap: 16},
  app: {fontFamily: f.medium, color: c.muted, fontSize: 14},
  detail: {fontFamily: f.body, color: c.text, fontSize: 16},
  peer: {minHeight: 48, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between'},
});
