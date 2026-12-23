import { reviewStyles } from './review-styles';
import { PublishedLaunchReview } from './PublishedLaunchReview';
import { useEffect, useRef, useState } from 'react';
import { Keyboard, StyleSheet, Text, View } from 'react-native';
import { SettingsComposer, SettingsField, SettingsPrimary, SettingsRoomHeader } from './SettingsRoom';
import { ShellPressable as Pressable } from './ShellPressable';
import type { SettingsActions } from './Shell';
import type { NappletConsentReview } from '../napplets/first-open-consent';
import { reviewAnswer, type ReviewAnswer } from '../napplets/saved-data-offer';
import { resolvePublishedReference } from '../napplets/resolve-link';
import { publishedOpenFailureText } from './published-settings-actions';
import { useShellStyles, type ShellPalette, type ShellFonts } from './theme';

/** A trusted settings surface for one explicit published open. */
export function OpenPublishedNapplet({ open, onBack }: { open: SettingsActions['openPublished']; onBack(): void }) {
  const { styles } = useShellStyles(createStyles);
  const [link, setLink] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [review, setReview] = useState<NappletConsentReview | null>(null);
  const [waiting, setWaiting] = useState(false);
  const pending = useRef<AbortController | null>(null);
  const decision = useRef<{review: NappletConsentReview; resolve(answer: ReviewAnswer): void} | null>(null);
  useEffect(() => () => { pending.current?.abort(); decision.current?.resolve(false); decision.current = null; }, []);
  const settle = (answer: ReviewAnswer) => {
    const selected = decision.current;
    decision.current = null;
    selected?.resolve(answer);
    setReview(null);
  };
  const decide = (answer: ReviewAnswer) => {
    if (decision.current?.review === review) settle(answer);
  };
  const cancel = () => {
    pending.current?.abort(); pending.current = null;
    settle(false); setBusy(false); setError('');
  };
  const address = link.trim();
  const valid = isValidAddress(address);
  const message = address && !valid ? 'Enter a valid root or named napplet address (naddr) or snapshot event link (nevent).' : error;
  const start = () => {
    if (busy || pending.current || !valid) return;
    Keyboard.dismiss();
    const controller = new AbortController();
    pending.current = controller;
    setWaiting(false);
    setBusy(true);
    setError('');
    void open(address, controller.signal, request => new Promise<ReviewAnswer>(resolve => {
      if (controller.signal.aborted) { resolve(false); return; }
      decision.current = {review: request, resolve};
      setReview(request);
    }), undefined, value => {
      if (pending.current === controller && !controller.signal.aborted) setWaiting(value);
    }).catch(error => {
      if (!controller.signal.aborted && pending.current === controller) setError(publishedOpenFailureText(error));
    }).finally(() => {
      if (pending.current === controller) pending.current = null;
      if (!controller.signal.aborted) setBusy(false);
    });
  };
  if (review) return <PublishedLaunchReview target={{ ...review, requiredDomains: review.domains }}
    {...(!review.accessGranted && {title: 'Allow this napplet?'})} changesAccess={!review.accessGranted} savedData={review.savedData}
    onAccept={ownData => decide(reviewAnswer(true, ownData))} onCancel={() => decide(false)}
    ids={reviewIds} />;
  return <View style={styles.screen}>
    <SettingsRoomHeader title="Open a napplet" onBack={onBack} />
    <SettingsComposer>
      <Text style={styles.label}>Napplet address</Text>
      <Text style={styles.detail}>Paste a root or named napplet address (naddr) or a snapshot link (nevent). We’ll verify the signed release and show you its publisher and requested access.</Text>
      <SettingsField testID="settings-napplet-address" accessibilityLabel="Napplet address" value={link}
        onChangeText={value => { setLink(value); setError(''); }} maxLength={8192} editable={!busy}
        placeholder="naddr1… or nevent1…" returnKeyType="go" submitBehavior="submit" onSubmitEditing={start} />
      {message !== '' && <Text testID="settings-napplet-error" accessibilityLiveRegion="polite" style={styles.error}>{message}</Text>}
      {busy && <Text testID="settings-napplet-loading" accessibilityLiveRegion="polite" style={styles.detail}>{waiting ? 'Waiting for connection…' : 'Finding and verifying the signed napplet…'}</Text>}
      <SettingsPrimary label={busy ? 'Verifying…' : 'Verify and open'} testID="settings-open-napplet" disabled={busy || !valid} onPress={start} />
      {busy && <Pressable accessibilityRole="button" testID="settings-napplet-cancel" onPress={cancel} style={styles.secondary}><Text style={styles.secondaryText}>Cancel opening</Text></Pressable>}
    </SettingsComposer>
  </View>;
}

function isValidAddress(address: string) {
  if (!address) return false;
  try { resolvePublishedReference(address); return true; }
  catch { return false; }
}

const reviewIds = { review: 'settings-napplet-review', approve: 'settings-napplet-approve', cancel: 'settings-napplet-reject' };

const createStyles = (colors: ShellPalette, fonts: ShellFonts) => StyleSheet.create({
  ...reviewStyles(colors, fonts),
  screen: { flex: 1, backgroundColor: colors.background },
  detail: { fontFamily: fonts.body, color: colors.muted, fontSize: 16, lineHeight: 23 },
  error: { fontFamily: fonts.medium, color: colors.accessRequiredUnavailable, fontSize: 15, lineHeight: 22 },
});
