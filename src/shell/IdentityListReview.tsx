import { reviewStyles } from './review-styles';
import {useReviewControl, usePermissionClaim} from './useReviewControl';
import type {ReviewSlot} from './review-slot';
import {publishedAppLabel, snapshotEventId} from '../napplets/published-identity';
import { TrustedBand } from './TrustedBand';
import {useEffect, useRef, useSyncExternalStore} from 'react';
import {AppState, ScrollView, StyleSheet, Text, View, type ViewInstance} from 'react-native';
import { ShellModal as Modal } from './ShellModal';
import { ShellPressable as Pressable } from './ShellPressable';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import type {IdentityListAccess, IdentityListAccessSnapshot} from '../identity/identity-permissions';
import {formatNpub} from '../security/public-identity';
import { useShellStyles, type ShellPalette, type ShellFonts } from './theme';
const empty: IdentityListAccessSnapshot = Object.freeze({grants: [], denied: [], review: null, busy: false, error: null});
const subscribe = () => () => {}, getEmpty = () => empty;
export function IdentityListReview({service, slot, blocked = false}: {slot?: ReviewSlot; service: IdentityListAccess | null; blocked?: boolean}) {
  const { styles } = useShellStyles(createStyles);
  const state = useSyncExternalStore(service?.subscribe ?? subscribe, service?.getSnapshot ?? getEmpty);
  const insets = useSafeAreaInsets();
  useEffect(() => {
    const subscription = AppState.addEventListener('change', next => {if (next !== 'active') service?.dismissPending();});
    return () => subscription.remove();
  }, [service]);
  useEffect(() => {if (blocked) service?.dismissPending();}, [service, blocked]);
  const shown = usePermissionClaim(slot, 'identity-list', blocked ? null : state.review);
  const control = useReviewControl(shown ? String(state.review!.id) : null);
  const decline = useRef<ViewInstance>(null);
  if (!service || !state.review || !shown) return null;
  const review = state.review, disabled = state.busy;
  const copy = {
    'private-bookmarks': {title:'Allow private bookmark access?',label:'private bookmarks',
      detail:'This napplet wants to read your private bookmarks. Allowing access shares your saved references with this napplet.'},
    'zaps': {title:'Allow zap receipt access?',label:'zap receipts',
      detail:'This napplet wants to read the amounts, senders and messages from zap receipts published by your Lightning address provider.'},
    'blocks': {title:'Allow blocked account access?',label:'blocked accounts',
      detail:'This napplet wants to read which accounts you have blocked in Hypergolic.'},
    'relay-direct': {title:'Allow encrypted message access?',label:'encrypted messages',
      detail:'This napplet can read the content of kind 4 messages addressed to this identity through its relay subscription.'},
    public: {title:'Allow public list access?',label:'public lists',
      detail:'This napplet wants to read your public mutes, bookmarks, pins and interests. These signed lists are already public on relays.'},
  }[review.owner.scope ?? 'public'];
  const manifestEventId = snapshotEventId(review.owner.appId);
  const decide = (allow: boolean) => {void service.decide(review.id, allow).catch(() => { /* Service publishes the current failure. */ });};
  return <Modal key={review.id} visible onShow={() => {control.onShow(); decline.current?.focus();}} transparent animationType="none" onRequestClose={() => {if (!disabled) decide(false);}}>
    <View style={[styles.backdrop, {paddingLeft: insets.left, paddingRight: insets.right}]}><View testID="identity-list-review" accessibilityViewIsModal style={[styles.sheet, {paddingBottom: Math.max(16, insets.bottom)}]}>
      <TrustedBand label={review.owner.scope === 'relay-direct' ? 'Encrypted messages' : 'List access'} />
      <ScrollView contentContainerStyle={styles.content}>
        <Text accessibilityRole="header" style={styles.title}>{copy.title}</Text>
        <Text style={styles.text}>{copy.detail}</Text>
        <Text style={styles.text}>Allow remembers this permission for this identity, publisher and app. You can revoke it in Settings.</Text>
        <View style={styles.summary}>
          <Text style={styles.label}>Selected public identity</Text>
          <Text selectable testID="identity-list-user" style={styles.mono}>{formatNpub(review.owner.user)}</Text>
        </View>
        <Text style={styles.label}>{manifestEventId ? 'Requesting snapshot (kind 5129)' : 'Requesting app'}</Text>
        <Text selectable testID="identity-list-app" style={styles.text}>{manifestEventId ?? publishedAppLabel(review.owner.appId)}</Text>
        {review.source === 'bundled' && <Text style={styles.text}>Reviewed bundled fixture</Text>}
        <Text style={styles.label}>{review.source === 'bundled' ? 'Publisher namespace' : 'Publisher'}</Text><Text selectable testID="identity-list-publisher" style={styles.mono}>{formatNpub(review.owner.publisher)}</Text>
        {state.error && <Text accessibilityLiveRegion="polite" style={styles.text}>{state.error}</Text>}
      </ScrollView>
      <View style={styles.actions}>
        <Pressable accessibilityRole="button" disabled={disabled || !control.ready} style={styles.primary} onPress={() => decide(true)}><Text style={styles.primaryText}>{disabled ? 'Saving permission…' : 'Allow ' + copy.label}</Text></Pressable>
        <Pressable ref={decline} accessibilityRole="button" disabled={disabled} style={styles.secondary} onPress={() => decide(false)}><Text style={styles.secondaryText}>{'Decline ' + copy.label}</Text></Pressable>
      </View>
    </View></View>
  </Modal>;
}
const createStyles = (colors: ShellPalette, fonts: ShellFonts) => StyleSheet.create({
  ...reviewStyles(colors, fonts),
  content: { gap: 12, padding: 20 },
});
