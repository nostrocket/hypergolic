import { reviewStyles } from './review-styles';
import {useReviewControl, usePermissionClaim} from './useReviewControl';
import type {ReviewSlot} from './review-slot';
import {publishedAppLabel} from '../napplets/published-identity';
import { TrustedBand } from './TrustedBand';
import {WorkspaceFullscreenContext} from './WorkspaceFullscreen';
import {useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore} from 'react';
import {AppState, FlatList, ScrollView, StyleSheet, Text, View, type ViewInstance} from 'react-native';
import { ShellModal as Modal } from './ShellModal';
import { ShellPressable as Pressable } from './ShellPressable';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import type {NotifyBroker, NotificationBadge, NotificationCard, NotifyReview} from '../presentation/notify-broker';
import {formatNpub} from '../security/public-identity';
import { useShellStyles, type ShellPalette, type ShellFonts } from './theme';
function Button({label, id, disabled, onPress}: {disabled?: boolean; label: string; id: string; onPress(): void}) {
  const { styles } = useShellStyles(createStyles);return <Pressable testID={id} disabled={disabled ?? false} accessibilityRole="button" onPress={onPress} style={styles.button}><Text style={styles.action}>{label}</Text></Pressable>;}
function NotificationContent({card, service}: {card: NotificationCard; service: NotifyBroker}) {
  const { styles } = useShellStyles(createStyles);
  return <View testID={'notify-card-' + card.id} style={styles.card}>
    <Text style={styles.detail}>From {publishedAppLabel(card.origin.appId)}</Text><Text selectable style={styles.publisher}>{formatNpub(card.origin.publisher)}</Text>
    <Pressable accessibilityRole="button" accessibilityLabel={[card.title, card.body].filter(Boolean).join("\n")} testID={'notify-click-' + card.id} onPress={() => service.interact(card.id)}><Text style={styles.name}>{card.title}</Text>{card.body !== '' && <Text style={styles.text}>{card.body}</Text>}</Pressable>
    {card.actions.map(action => <Button key={action.id} id={'notify-action-' + action.id} label={action.label} onPress={() => service.interact(card.id, action.id)}/>)}
    <Button id={'notify-dismiss-' + card.id} label="Dismiss" onPress={() => service.dismiss(card.id)}/>
  </View>;
}
function NotificationPermission({review, service}: {review: NotifyReview; service: NotifyBroker}) {
  const { styles } = useShellStyles(createStyles);
  const insets = useSafeAreaInsets();
  const control = useReviewControl(review.id);
  const decline = useRef<ViewInstance>(null);
  const distinctChannel = review.channel !== '' && review.channel !== review.label;
  return <Modal visible transparent animationType="fade" onShow={() => {control.onShow(); decline.current?.focus();}}
    onRequestClose={() => service.decide(review.id, false)}>
    <View style={[styles.backdrop, {paddingTop: insets.top, paddingLeft: insets.left, paddingRight: insets.right}]}>
      <View style={styles.sheet} accessibilityViewIsModal>
        <TrustedBand label="Notification access" />
        <ScrollView contentContainerStyle={[styles.body, {paddingBottom: Math.max(insets.bottom, 24)}]}>
          <Text accessibilityRole="header" style={styles.title}>Allow notifications?</Text>
          <View style={styles.attribution}>
            <Text selectable style={styles.name}>{review.origin.snapshot?.title ?? publishedAppLabel(review.origin.appId)}</Text>
            <Text selectable style={styles.publisher}>{formatNpub(review.origin.publisher)}</Text>
            {review.origin.snapshot && <Text selectable style={styles.publisher}>Snapshot (kind 5129) · {review.origin.snapshot.eventId}</Text>}
          </View>
          <View style={styles.summary}>
            <Text style={styles.label}>Selected identity</Text>
            <Text selectable style={styles.publisher}>{formatNpub(review.origin.user)}</Text>
          </View>
          <View style={styles.attribution}>
            <Text selectable testID={distinctChannel ? undefined : 'notify-review-channel'} style={styles.name}>{review.label}</Text>
            {distinctChannel && <Text selectable testID="notify-review-channel" style={styles.text}>{review.channel}</Text>}
            <Text style={styles.text}>Remember this notification permission for this identity, napplet and channel. Revoke it in Settings. Alerts stay inside Hypergolic and clear when the app enters the background.</Text>
          </View>
          <View style={styles.group}>
            <Pressable testID="notify-allow" disabled={!control.ready} accessibilityRole="button" style={styles.primary}
              onPress={() => service.decide(review.id, true)}><Text style={styles.primaryText}>Allow notifications</Text></Pressable>
            <Pressable ref={decline} testID="notify-deny" accessibilityRole="button" style={styles.secondary}
              onPress={() => service.decide(review.id, false)}><Text style={styles.secondaryText}>Not now</Text></Pressable>
          </View>
        </ScrollView>
      </View>
    </View>
  </Modal>;
}
export function NotificationReview({service, slot, blocked}: {service: NotifyBroker; slot?: ReviewSlot; blocked: boolean}) {
  const {review} = useSyncExternalStore(service.subscribe, service.getSnapshot);
  const shown = usePermissionClaim(slot, 'notify', blocked ? null : review);
  return shown && review ? <NotificationPermission key={review.id} review={review} service={service}/> : null;
}

type CentreEntry = Readonly<{kind: 'card'; card: NotificationCard}> | Readonly<{kind: 'badge'; badge: NotificationBadge}>;
export function Notifications({service, blocked}: {service: NotifyBroker; blocked: boolean}) {
  const { styles } = useShellStyles(createStyles);
  const fullscreen = useContext(WorkspaceFullscreenContext);
  const snapshot = useSyncExternalStore(service.subscribe, service.getSnapshot), [opened, setOpened] = useState(false), insets = useSafeAreaInsets();
  useEffect(() => {
    const timer = setInterval(() => service.refresh(), 250), listener = AppState.addEventListener('change', state => {if (state !== 'active') setOpened(false); service.refresh();});
    return () => {clearInterval(timer); listener.remove();};
  }, [service]);
  const entries = useMemo<readonly CentreEntry[]>(() => [...snapshot.cards.map(card => ({kind: 'card' as const, card})), ...snapshot.attributedBadges.map(badge => ({kind: 'badge' as const, badge}))], [snapshot.cards, snapshot.attributedBadges]);
  const renderEntry = useCallback(({item}: {item: CentreEntry}) => item.kind === 'card' ? <NotificationContent card={item.card} service={service}/> : <View testID={'notify-badge-' + publishedAppLabel(item.badge.origin.appId)} style={styles.card}><Text style={styles.name}>{publishedAppLabel(item.badge.origin.appId)}</Text><Text style={styles.publisher}>{formatNpub(item.badge.origin.publisher)}</Text><Text style={styles.text}>Badge count: {item.badge.count}</Text></View>, [service, styles]);
  if (blocked) return null;
  const toast = !fullscreen && !opened && !snapshot.review ? snapshot.toast : undefined;
  const badge = Object.values(snapshot.badges).reduce((sum, count) => sum + count, 0);
  return <>
    {toast && <View testID="notify-toast" style={styles.toast}><View style={styles.card}>
      <Text numberOfLines={1} style={styles.detail}>From {publishedAppLabel(toast.origin.appId)}</Text><Text numberOfLines={1} style={styles.publisher}>{formatNpub(toast.origin.publisher)}</Text>
      <Text numberOfLines={1} style={styles.name}>{toast.title}</Text>{toast.body !== '' && <Text numberOfLines={2} style={styles.text}>{toast.body}</Text>}
      <Button id="notify-toast-open" label="View notification" onPress={() => setOpened(true)}/>
    </View></View>}
    {!fullscreen && (snapshot.cards.length > 0 || badge > 0) && !snapshot.review && <View style={styles.launcher}><Button id="notify-centre-open" label={'Notifications (' + snapshot.cards.length + '), badges ' + badge} onPress={() => setOpened(true)}/></View>}
    <Modal visible={opened && !snapshot.review} transparent animationType="fade" onRequestClose={() => setOpened(false)}><View style={[styles.backdrop, {paddingTop: insets.top, paddingLeft: insets.left, paddingRight: insets.right}]}><View accessibilityViewIsModal style={styles.sheet}><FlatList
      data={entries}
      keyExtractor={item => item.kind === 'card' ? 'card-' + item.card.id : 'badge-' + item.badge.origin.generation}
      contentContainerStyle={[styles.body, {paddingBottom: Math.max(insets.bottom, 24)}]}
      ListHeaderComponent={<View style={styles.group}><Text accessibilityRole="header" style={styles.title}>Notifications</Text><Button id="notify-centre-close" label="Done" onPress={() => setOpened(false)}/></View>}
      renderItem={renderEntry}
      ListEmptyComponent={<Text style={styles.detail}>No current notifications.</Text>}/></View></View></Modal>
  </>;
}
const createStyles = (colors: ShellPalette, fonts: ShellFonts) => StyleSheet.create({
  ...reviewStyles(colors, fonts),
  body: { padding: 20, gap: 16 },
  group: { gap: 8 },
  attribution: { gap: 5 },
  name: { fontFamily: fonts.strong, fontSize: 18, color: colors.text },
  detail: { fontFamily: fonts.body, color: colors.muted, fontSize: 15 },
  publisher: { fontFamily: fonts.mono, color: colors.muted, fontSize: 12 },
  button: { minHeight: 48, borderRadius: 12, paddingHorizontal: 14, paddingVertical: 10, justifyContent: 'center', backgroundColor: colors.raised },
  action: { fontFamily: fonts.strong, color: colors.accent, fontSize: 16 },
  card: { backgroundColor: colors.surface, borderColor: colors.subtle, borderWidth: 1, padding: 16, gap: 8, borderRadius: 16 },
  toast: { paddingHorizontal: 16, paddingTop: 8 },
  launcher: { paddingHorizontal: 16, paddingVertical: 8 },
});
