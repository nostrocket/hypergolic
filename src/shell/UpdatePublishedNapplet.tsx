import { UpdateAccessReview, UpdateVersionReview } from './UpdateReview';
import { reviewStyles } from './review-styles';
import {observeUpdateAvailability} from '../neighbor/update-runtime';
import { publishedOpenFailureText } from './published-settings-actions';
import { PublishedLoadError } from '../napplets/loader';
import { useContext, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';
import { ShellPressable as Pressable } from './ShellPressable';
import type { SettingsActions } from './Shell';
import type { NappletDescriptor } from './workspace';
import { publishedCapabilityCompatibility, type NappletConsentReview } from '../napplets/first-open-consent';
import type { PublishedUpdateReview } from '../napplets/published-session';
import { useShellStyles, type ShellPalette, type ShellFonts } from './theme';
import { RuntimeContext } from '../runtime/RuntimeContext';
import { snapshotEventId } from '../napplets/published-identity';

import { PublishedUpdateContext } from './PublishedUpdateContext';

export function FailedPinUpdate({session, active, inputBlocked}: {
  session: NappletDescriptor; active: boolean | undefined; inputBlocked: boolean | undefined;
}) {
  const runtime = useContext(RuntimeContext);
  const check = useContext(PublishedUpdateContext);
  if (!runtime || !active || inputBlocked || !check || snapshotEventId(session.appId)) return null;
  return <UpdatePublishedNapplet session={session} check={check} compact />;
}

type Review = { kind: 'update'; request: PublishedUpdateReview } | { kind: 'access'; request: NappletConsentReview };

function PublishedCapabilityDetails({session}: {session: NappletDescriptor}) {
  const { styles } = useShellStyles(createStyles);
  const runtime = useContext(RuntimeContext);
  let requested: ReturnType<NonNullable<typeof runtime>['publishedCapabilities']> = null;
  try { requested = runtime?.publishedCapabilities(session) ?? null; } catch { /* Closed or stale sessions have no live claims. */ }
  if (!requested) return null;
  const {requiredDomains, optionalDomains} = requested;
  const {unsupportedDomains, unsupportedOptionalDomains} = publishedCapabilityCompatibility(requiredDomains, optionalDomains);
  return <View>
    <Text testID={`published-capabilities-${session.id}`} style={styles.detail}>Required · {requiredDomains.join(', ') || 'none'}</Text>
    {optionalDomains.length > 0 && <Text style={styles.detail}>Optional · {optionalDomains.join(', ')}</Text>}
    {unsupportedDomains.length > 0 && <Text style={styles.warning}>Required capabilities unavailable · {unsupportedDomains.join(', ')}</Text>}
    {unsupportedOptionalDomains.length > 0 && <Text style={styles.detail}>Optional capabilities unavailable · {unsupportedOptionalDomains.join(', ')}</Text>}
  </View>;
}

/** Discover first; a verified candidate never changes the running pin without a separate decision. */
export function UpdatePublishedNapplet({ session, check, compact = false }: {
  session: NappletDescriptor; check: SettingsActions['checkPublishedUpdate']; compact?: boolean;
}) {
  const { styles, colors } = useShellStyles(createStyles);
  const runtime = useContext(RuntimeContext);
  const [nearby,setNearby]=useState<string|undefined>();
  useEffect(()=>{
    let sequence=0, live=true;
    const check=async()=>{
      const revision=++sequence;
      const name=await runtime?.nearbyUpdateAvailable?.(session).catch(()=>undefined);
      if (live && revision===sequence) setNearby(name);
    };
    void check();
    const stop=observeUpdateAvailability(()=>{void check();});
    return ()=>{live=false; stop();};
  },[runtime,session]);
  const [busy, setBusy] = useState(false);
  const [review, setReview] = useState<Review | null>(null);
  const [status, setStatus] = useState('');
  const pending = useRef<AbortController | null>(null);
  const decision = useRef<{review: Review; resolve(accepted: boolean): void} | null>(null);
  useEffect(() => () => { pending.current?.abort(); decision.current?.resolve(false); decision.current = null; }, []);
  const decide = (accepted: boolean) => {
    const selected = decision.current;
    if (!selected || selected.review !== review) return;
    decision.current = null;
    selected.resolve(accepted);
    setReview(null);
  };
  const requestDecision = (next: Review, controller: AbortController) => new Promise<boolean>(resolve => {
    if (controller.signal.aborted) { resolve(false); return; }
    decision.current = {review: next, resolve};
    setReview(next);
  });
  const start = () => {
    if (busy || pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    setStatus('');
    void check(session, controller.signal,
      request => requestDecision({ kind: 'update', request }, controller),
      request => requestDecision({ kind: 'access', request }, controller),!!nearby)
      .then(updated => { if (!controller.signal.aborted && !updated) setStatus('There is no newer verified version available.'); })
      .catch(error => {
        if (controller.signal.aborted) return;
        if (error instanceof PublishedLoadError && error.code === 'PUBLISHED_NOT_FOUND') {
          setStatus('The saved revision is unavailable. To choose a replacement, close this card, remove its Home pin and reopen the publication.');
        } else if (error instanceof PublishedLoadError && error.code === 'PUBLISHED_NO_DOWNLOAD_SERVER') {
          setStatus(publishedOpenFailureText(error));
        } else {
          setStatus('Update cancelled or unavailable. Your current version is still selected.');
        }
      })
      .finally(() => {
        if (pending.current === controller) pending.current = null;
        if (!controller.signal.aborted) setBusy(false);
      });
  };
  if (review?.kind === 'update') return <UpdateVersionReview title={session.title} sessionId={session.id} request={review.request} decide={decide} />;
  if (review?.kind === 'access') return <UpdateAccessReview sessionId={session.id} request={review.request} decide={decide} />;
  return <View style={styles.card}>
    {!compact && <>
      <Text style={styles.title}>{session.title}</Text>
      <Text selectable style={styles.claim}>Pinned event {session.eventId}</Text>
      <PublishedCapabilityDetails session={session} />
    </>}
    {status !== '' && <Text accessibilityLiveRegion="polite" style={styles.detail}>{status}</Text>}
    <Pressable accessibilityRole="button" testID={`published-update-check-${session.id}`} disabled={busy} accessibilityState={{ disabled: busy }} onPress={start} style={styles.secondary}>
      {busy ? <ActivityIndicator color={colors.accent} /> : <Text style={styles.secondaryText}>{nearby ? 'Review update from '+nearby : 'Check for update'}</Text>}
    </Pressable>
  </View>;
}

const createStyles = (colors: ShellPalette, fonts: ShellFonts) => StyleSheet.create({
  ...reviewStyles(colors, fonts),
  card: { gap: 12, padding: 18, borderWidth: 1, borderColor: colors.subtle, borderRadius: 16, backgroundColor: colors.surface },
  title: { fontFamily: fonts.strong, color: colors.text, fontSize: 20 },
  detail: { fontFamily: fonts.body, color: colors.muted, fontSize: 15, lineHeight: 22 },
  claim: { fontFamily: fonts.mono, color: colors.text, fontSize: 12 },
  warning: { fontFamily: fonts.medium, color: colors.accessOptionalUnavailable, fontSize: 16, lineHeight: 23 },
});
