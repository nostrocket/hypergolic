import {publishedAppLabel} from '../napplets/published-identity';
import {useCallback, useEffect, useRef, useState} from 'react';
import {AppState, FlatList, StyleSheet, Text, View} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ShellModal as Modal } from './ShellModal';
import { ShellPressable as Pressable } from './ShellPressable';
import type {NotificationSettingsService} from '../presentation/notify-settings';
import type {NotifyPermission} from '../presentation/notify-permissions';
import {formatNpub} from '../security/public-identity';
import { useShellStyles, type ShellPalette, type ShellFonts } from './theme';
function PermissionRow({permission, busy, revoke}: {permission: NotifyPermission; busy: boolean; revoke(permission: NotifyPermission): void}) {
  const { styles } = useShellStyles(createStyles);
  const press = useCallback(() => revoke(permission), [permission, revoke]);
  return <View style={styles.permission}><Text style={styles.title}>{publishedAppLabel(permission.appId)}</Text><Text selectable style={styles.publisher}>{formatNpub(permission.publisher)}</Text><Text style={styles.detail}>{permission.channel || 'General notifications'}</Text>
    <Pressable testID={'notify-revoke-' + publishedAppLabel(permission.appId) + '-' + (permission.channel || 'general')} accessibilityRole="button" disabled={busy} accessibilityState={{disabled: busy}} onPress={press} style={styles.button}><Text style={styles.action}>Revoke notification permission</Text></Pressable></View>;
}
export function NotificationSettings({service}: {service: NotificationSettingsService}) {
  const { styles } = useShellStyles(createStyles);
  const insets = useSafeAreaInsets();
  const [state, setState] = useState<{rows: readonly NotifyPermission[] | null; busy: boolean; status: string}>({rows: null, busy: true, status: ''});
  const pending = useRef<AbortController | null>(null), [opened, setOpened] = useState(false);
  useEffect(() => {
    let mounted = true;
    function refresh() {
      pending.current?.abort(); const controller = new AbortController(); pending.current = controller;
      void service.list({signal: controller.signal}).then(rows => {if (mounted && !controller.signal.aborted) setState({rows, busy: false, status: ''});}).catch(() => {if (mounted && !controller.signal.aborted) setState({rows: null, busy: false, status: 'Notification permissions are unavailable.'});});
    }
    refresh(); const subscription = AppState.addEventListener('change', next => {if (next === 'active') refresh(); else {pending.current?.abort(); setOpened(false);}});
    return () => {mounted = false; pending.current?.abort(); subscription.remove();};
  }, [service]);
  const revoke = useCallback(async (permission: NotifyPermission) => {
    if (state.busy || pending.current?.signal.aborted) return;
    pending.current?.abort(); const controller = new AbortController(); pending.current = controller;
    setState(previous => ({...previous, busy: true, status: ''}));
    try {const rows = await service.revoke(permission, {signal: controller.signal}); if (!controller.signal.aborted) setState({rows, busy: false, status: 'Notification permission revoked.'});}
    catch {if (!controller.signal.aborted) setState(previous => ({...previous, busy: false, status: 'Revocation could not be confirmed. Reopen Settings to check saved permissions.'}));}
  }, [service, state.busy]);
  const renderPermission = useCallback(({item}: {item: NotifyPermission}) => <PermissionRow permission={item} busy={state.busy} revoke={revoke}/>, [revoke, state.busy]);
  return <>
    <Pressable testID="notify-permissions-open" accessibilityRole="button" onPress={() => setOpened(true)} style={styles.entry}>
      <View style={styles.entryText}>
        <Text style={styles.title}>Notification permissions</Text>
        <Text style={styles.detail}>{state.rows === null ? state.status || 'Reading permissions…'
          : state.rows.length === 0 ? 'No permissions saved for this identity' : `${state.rows.length} saved for this identity`}</Text>
      </View>
      <Text accessible={false} importantForAccessibility="no" style={styles.chevron}>›</Text>
    </Pressable>
    <Modal visible={opened} transparent animationType="fade" onRequestClose={() => setOpened(false)}>
      <View style={[styles.backdrop, {paddingTop: insets.top, paddingLeft: insets.left, paddingRight: insets.right}]}>
        <View style={[styles.panel, {paddingBottom: Math.max(12, insets.bottom)}]} accessibilityViewIsModal>
          <View style={styles.header}>
            <Text accessibilityRole="header" style={styles.heading}>Notification permissions</Text>
            <Pressable testID="notify-permissions-close" accessibilityRole="button" onPress={() => setOpened(false)} style={styles.done}>
              <Text style={styles.action}>Done</Text>
            </Pressable>
          </View>
          <FlatList data={state.rows ?? []} contentContainerStyle={styles.sheet} keyExtractor={row => JSON.stringify([row.publisher, row.appId, row.channel])}
            ListHeaderComponent={<Text style={styles.detail}>Each permission belongs to one napplet and channel for this identity. Revoking it clears its alerts and badge. The next request needs your approval.</Text>}
            ListFooterComponent={state.status !== '' ? <Text testID="notify-settings-status" accessibilityLiveRegion="polite" style={styles.detail}>{state.status}</Text> : undefined}
            ListEmptyComponent={state.rows !== null && !state.busy ? <Text testID="notify-permissions-empty" style={styles.empty}>No saved notification permissions for this identity.</Text> : undefined}
            renderItem={renderPermission} />
        </View>
      </View>
    </Modal>
  </>;
}
const createStyles = (colors: ShellPalette, fonts: ShellFonts) => StyleSheet.create({
  backdrop: {flex: 1, justifyContent: 'flex-end', backgroundColor: colors.shade},
  panel: {maxHeight: '100%', backgroundColor: colors.background, borderTopLeftRadius: 24, borderTopRightRadius: 24, paddingTop: 12},
  header: {flexDirection: 'row', alignItems: 'center', paddingHorizontal: 20, gap: 12},
  heading: {flex: 1, fontFamily: fonts.strong, fontSize: 23, color: colors.text},
  done: {justifyContent: 'center', alignItems: 'center'},
  sheet: {paddingHorizontal: 20, paddingVertical: 12, gap: 14},
  entry: {minHeight: 66, paddingHorizontal: 16, paddingVertical: 12, borderRadius: 16, backgroundColor: colors.surface, flexDirection: 'row', alignItems: 'center', gap: 12},
  entryText: {flex: 1, gap: 4},
  chevron: {fontFamily: fonts.body, color: colors.muted, fontSize: 24},
  title: {fontFamily: fonts.strong, fontSize: 18, color: colors.text},
  detail: {fontFamily: fonts.body, fontSize: 15, lineHeight: 22, color: colors.muted},
  empty: {fontFamily: fonts.medium, fontSize: 16, color: colors.text, padding: 16, borderRadius: 16, backgroundColor: colors.surface},
  publisher: {fontFamily: fonts.mono, fontSize: 13, color: colors.muted},
  permission: {gap: 8, padding: 16, borderRadius: 16, backgroundColor: colors.surface},
  button: {minHeight: 48, paddingVertical: 10, justifyContent: 'center'},
  action: {fontFamily: fonts.medium, fontSize: 16, color: colors.accent},
});
