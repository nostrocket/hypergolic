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
import type {IdentityListAccess, IdentityListAccessSnapshot, IdentityPermissionDecision} from '../identity/identity-permissions';
import {formatNpub} from '../security/public-identity';
import { useShellStyles, type ShellPalette, type ShellFonts } from './theme';
const empty: IdentityListAccessSnapshot = Object.freeze({grants: [], denied: [], review: null, busy: false, error: null});
const subscribe = () => () => {}, getEmpty = () => empty;
export function IdentityListReview({service, slot, blocked = false}: {slot?: ReviewSlot; service: IdentityListAccess | null; blocked?: boolean}) {
  const state = useSyncExternalStore(service?.subscribe ?? subscribe, service?.getSnapshot ?? getEmpty);
  useEffect(() => {
    const subscription = AppState.addEventListener('change', next => {if (next !== 'active') service?.dismissPending();});
    return () => subscription.remove();
  }, [service]);
  useEffect(() => {if (blocked) service?.dismissPending();}, [service, blocked]);
  const shown = usePermissionClaim(slot, 'identity-list', blocked ? null : state.review);
  if (!service || !state.review || !shown) return null;
  return <PermissionSheet key={state.review.id} service={service} review={state.review} disabled={state.busy} error={state.error} />;
}

function PermissionSheet({service,review,disabled,error}: {
  service: IdentityListAccess; review: NonNullable<IdentityListAccessSnapshot['review']>; disabled: boolean; error: string | null;
}) {
  const {styles} = useShellStyles(createStyles);
  const insets = useSafeAreaInsets();
  const control = useReviewControl(String(review.id));
  const decline = useRef<ViewInstance>(null);
  const copy = {
    'zaps': {title:'Allow zap receipt access?',label:'zap receipts',
      detail:'This napplet wants to read the amounts, senders and messages from zap receipts published by your Lightning address provider.'},
    'blocks': {title:'Allow blocked account access?',label:'blocked accounts',
      detail:'This napplet wants to read which accounts you have blocked in Hypergolic.'},
    'relay-direct': {title:'Let this napplet read your private messages?',label:'private messages',
      detail:'It can read encrypted messages other people sent to this identity, including old ones. It can also send what it reads to other servers.'},
    public: {title:'Allow public list access?',label:'public lists',
      detail:'This napplet wants to read your public mutes, bookmarks, pins and interests. These signed lists are already public on relays.'},
  }[review.owner.scope ?? 'public'];
  const manifestEventId = snapshotEventId(review.owner.appId);
  const messages = review.owner.scope === 'relay-direct';
  const decide = (decision: IdentityPermissionDecision) => {void service.decide(review.id, decision).catch(() => { /* Service publishes the current failure. */ });};
  return <Modal visible onShow={() => {control.onShow(); decline.current?.focus();}} transparent animationType="none" onRequestClose={() => {if (!disabled) decide('decline');}}>
    <View style={[styles.backdrop, {paddingLeft: insets.left, paddingRight: insets.right}]}><View testID="identity-list-review" accessibilityViewIsModal style={[styles.sheet, {paddingBottom: Math.max(16, insets.bottom)}]}>
      <TrustedBand label={messages ? 'Private messages' : 'List access'} />
      <ScrollView contentContainerStyle={styles.content}>
        <Text accessibilityRole="header" style={styles.title}>{copy.title}</Text>
        <Text style={styles.text}>{copy.detail}</Text>
        <Text style={styles.text}>{messages ? '“Allow this time” ends when you close this napplet, change identity or restart Hypergolic. “Always allow this version” does not cover updates, and you can revoke it in Settings.'
          : 'Allow remembers this permission for this identity, publisher and app. You can revoke it in Settings.'}</Text>
        <View style={styles.summary}>
          <Text style={styles.label}>Selected public identity</Text>
          <Text selectable testID="identity-list-user" style={styles.mono}>{formatNpub(review.owner.user)}</Text>
        </View>
        <Text style={styles.label}>{manifestEventId ? 'Requesting snapshot (kind 5129)' : 'Requesting app'}</Text>
        <Text selectable testID="identity-list-app" style={styles.text}>{manifestEventId ?? publishedAppLabel(review.owner.appId)}</Text>
        {review.source === 'bundled' && <Text style={styles.text}>Reviewed bundled fixture</Text>}
        <Text style={styles.label}>{review.source === 'bundled' ? 'Publisher namespace' : 'Publisher'}</Text><Text selectable testID="identity-list-publisher" style={styles.mono}>{formatNpub(review.owner.publisher)}</Text>
        {error && <Text accessibilityLiveRegion="polite" style={styles.text}>{error}</Text>}
      </ScrollView>
      <View style={styles.actions}>
        <Pressable accessibilityRole="button" disabled={disabled || !control.ready} style={styles.primary} onPress={() => decide(messages ? 'once' : 'always')}><Text style={styles.primaryText}>{disabled ? 'Saving permission…' : messages ? 'Allow this time' : 'Allow ' + copy.label}</Text></Pressable>
        {messages && <Pressable accessibilityRole="button" disabled={disabled || !control.ready} style={styles.secondary} onPress={() => decide('always')}><Text style={styles.secondaryText}>Always allow this version</Text></Pressable>}
        <Pressable ref={decline} accessibilityRole="button" disabled={disabled} style={styles.secondary} onPress={() => decide('decline')}><Text style={styles.secondaryText}>{messages ? 'Decline' : 'Decline ' + copy.label}</Text></Pressable>
      </View>
    </View></View>
  </Modal>;
}
const createStyles = (colors: ShellPalette, fonts: ShellFonts) => StyleSheet.create({
  ...reviewStyles(colors, fonts),
  content: { gap: 12, padding: 20 },
});
