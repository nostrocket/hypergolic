import {confirmedExit, rendererRecovery, type HostFailure} from './renderer-recovery';
import {discoveryRelayScope, usesDiscoveryRelayScope} from '../network/discovery-scope';
import { PublishedOpenError, publishedOpenFailureText } from '../napplets/published-open-failure';
import {randomUUID} from 'expo-crypto';
import {ShellAudioContext} from '../shell/ShellAudioContext';
import type {ShellAudioEvent} from '../shell/shell-audio';
import { UnavailableBundledVersion } from '../shell/fixtures';
import { FailedPinUpdate } from '../shell/UpdatePublishedNapplet';
import { PublishedLaunchReview } from '../shell/PublishedLaunchReview';
import type { CloseCheckEvent } from '../shell/close-check';
import { useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type Ref } from 'react';
import {useNativeZoomTarget} from './useNativeZoomTarget';
import type {NativeZoomReply, ZoomResetRegistration} from '../shell/zoom-reset';
import { requireNativeView } from 'expo';
import { ActivityIndicator, AppState, Platform, ScrollView, StyleSheet, Text, View, type NativeSyntheticEvent, type ViewProps } from 'react-native';
import { ShellPressable as Pressable } from '../shell/ShellPressable';
import type { NappletDescriptor } from '../shell/workspace';
import type { NativeCapabilityEvent, PublishedRuntimeBinding, RuntimeOwner } from './runtime-owner';
import { RuntimeContext } from './RuntimeContext';
import type { NappletConsentReview } from '../napplets/first-open-consent';
import { reviewAnswer, type ReviewAnswer } from '../napplets/saved-data-offer';
import { useShellStyles, type ShellPalette, type ShellFonts } from '../shell/theme';

export type HostEvent = { type: 'ready'; sessionId: string; generation?: string } | HostFailure | CloseCheckEvent;
interface Props extends ViewProps {
  session: NappletDescriptor;
  closeCheck?: string;
  /** Asked while the card is in the background. A close check or a checkpoint goes first. */
  idleCheck?: string;
  onZoomTarget?: ZoomResetRegistration;
  active?: boolean;
  inputBlocked?: boolean;
  gameControls?: boolean;
  covered?: boolean;
  onHostEvent: (event: NativeSyntheticEvent<HostEvent>) => void;
}
type NativeEvent = {type: 'neighbor-busy'; sessionId: string; generation: string} | HostEvent | NativeCapabilityEvent | NativeZoomReply | ShellAudioEvent;
interface NativeProps extends ViewProps {
  ref?: Ref<object>;
  zoomReset?: string;
  sessionId?: string;
  closeCheck?: string;
  configuration?: string;
  publishedArtifact?: string;
  active?: boolean;
  inputBlocked?: boolean;
  gameControls?: boolean;
  covered?: boolean;
  onHostEvent: (event: NativeSyntheticEvent<NativeEvent>) => void;
}
const NativeHost = (Platform.OS === 'android' || Platform.OS === 'ios') ? requireNativeView<NativeProps>('HypergolicNappletHost') : null;

/** Remove the failed host before opening a new generation through normal admission.
 * A dead hidden card must not restart itself, other cards, or any prior requests. */
export function NappletHost({onHostEvent, covered, ...props}: Props) {
  const [recovery] = useState(() => rendererRecovery(props.session.id));
  const [attempt, setAttempt] = useState(0);
  const [pending, setPending] = useState<'reopen' | 'manual' | null>(null);
  const visible = !!props.active && !props.inputBlocked && !props.closeCheck && !covered;
  const receive = useCallback((event: NativeSyntheticEvent<HostEvent>) => {
    const action = recovery.receive(attempt, event.nativeEvent);
    if (action === 'ignore') return;
    if (action !== 'forward') setPending(action);
    onHostEvent(event);
  }, [attempt, onHostEvent, recovery]);
  const resume = useCallback(() => {
    const next = recovery.resume(attempt, visible, AppState.currentState === 'active');
    if (next !== undefined) { setAttempt(next); setPending(null); }
  }, [attempt, recovery, visible]);
  useLayoutEffect(() => {
    if (pending !== 'reopen' || !visible) return;
    // Let native teardown and the old binding's cleanup finish before remount.
    const subscription = AppState.addEventListener('change', resume);
    const scheduled = setTimeout(resume, 0);
    return () => { clearTimeout(scheduled); subscription.remove(); };
  }, [pending, visible, resume]);

  if (pending) return <StoppedHost {...props} retry={pending === 'manual' ? resume : undefined} />;
  return <HostGeneration key={attempt} {...props} covered={covered} onHostEvent={receive} />;
}

function StoppedHost({session, style, retry, active, inputBlocked}: Omit<Props, 'onHostEvent'> & {retry?: () => void}) {
  const {styles, colors} = useShellStyles(createStyles);
  return <View style={[style, styles.center]}>
    {retry ? <>
      <Text accessibilityRole="header" style={styles.heading}>{session.title} stopped</Text>
      <Text style={styles.detail}>Unsaved changes may have been lost.</Text>
      <Pressable accessibilityRole="button" testID={`renderer-retry-${session.id}`} onPress={retry} style={styles.action}>
        <Text style={styles.actionText}>Try again</Text>
      </Pressable>
      {session.source === 'published' && <FailedPinUpdate session={session} active={active} inputBlocked={inputBlocked} />}
    </> : <>
      <ActivityIndicator color={colors.accent} />
      <Text accessibilityLiveRegion="polite" style={styles.heading}>Reopening {session.title}…</Text>
    </>}
  </View>;
}

function HostGeneration(props: Props) {
  if (props.session.source === 'published') return <PublishedNappletHost {...props} />;
  if (usesDiscoveryRelayScope(props.session)) return <DiscoverNappletHost {...props} />;
  return <BundledNappletHost {...props} />;
}

function DiscoverNappletHost(props: Props) {
  const revision = useSyncExternalStore(discoveryRelayScope.subscribe, discoveryRelayScope.getSnapshot);
  const [mountedRevision, setMountedRevision] = useState(revision);
  const active = props.active === true;
  if (active && mountedRevision !== revision) setMountedRevision(revision);
  // Retire the old renderer immediately. Reopen on return from settings.
  if (!active && mountedRevision !== revision) return null;
  return <BundledNappletHost key={revision} {...props} />;
}

function BundledNappletHost({ session, onHostEvent, onZoomTarget, idleCheck, ...props }: Props) {
  const {zoomRef, zoomReady, clearZoomTarget, zoomReply, zoomNativeProps} = useNativeZoomTarget(session.id, props.active === true, onZoomTarget);
  const runtime = useContext(RuntimeContext);
  const [binding] = useState(() => {
    try { return runtime?.open(session) ?? null; }
    catch (error) {
      if (error instanceof UnavailableBundledVersion) return error;
      throw error;
    }
  });
  const unavailable = binding instanceof UnavailableBundledVersion;
  const liveBinding = unavailable ? null : binding;
  useLayoutEffect(() => () => liveBinding?.revoke(), [liveBinding]);
  const receive = useCallback((event: NativeSyntheticEvent<NativeEvent>) => {
    const message = event.nativeEvent;
    if (message.sessionId !== session.id) return;
    if (message.type === 'shell-audio' || message.type === 'neighbor-busy') return;
    if (zoomReply(message)) return;
    if (message.type === 'capability') { liveBinding?.receive(message); return; }
    if (message.type === 'ready' && message.generation) zoomReady(message.generation);
    if (message.type === 'error') {clearZoomTarget(); liveBinding?.revoke();}
    onHostEvent(event as NativeSyntheticEvent<HostEvent>);
  }, [liveBinding, onHostEvent, session.id, zoomReady, clearZoomTarget, zoomReply]);
  if (unavailable) return <Text>This bundled version is unavailable. Close this card to open the current version.</Text>;
  if (NativeHost === null) return <Text>Napplet execution is available in the Android and iOS builds.</Text>;
  return <NativeHost {...props} {...zoomNativeProps} closeCheck={props.closeCheck || idleCheck || ''} ref={zoomRef} {...(liveBinding ? { configuration: liveBinding.configuration } : { sessionId: session.id })} onHostEvent={receive} />;
}

const noCheckpoint = () => '';
const noCheckpointSubscription = () => () => undefined;

/** A mounted binding owns one timer across blur, foreground changes and restore. */
function watchCheckpoint(binding: PublishedRuntimeBinding, background: boolean,
  canSuspend: () => boolean, onRestoreFailure: () => void) {
  const checkpoint = binding.checkpoint!;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  function checkRestore() {
    if (!checkpoint.restoring()) return;
    binding.revoke();
    onRestoreFailure();
  }
  function retrySave() {
    if (!canSuspend()) checkpoint.request(true, randomUUID);
  }
  function refresh() {
    clearTimeout(timeout);
    if (AppState.currentState !== 'active') { checkpoint.cancel(); return; }
    const command = checkpoint.request(background, randomUUID);
    if (command?.id.startsWith('restore-')) timeout = setTimeout(checkRestore, 17_000);
    // A request in flight at blur can delay the guest's first durable save.
    else if (background) timeout = setTimeout(retrySave, 3_000);
  }
  refresh();
  const subscription = AppState.addEventListener('change', refresh);
  return () => { clearTimeout(timeout); subscription.remove(); };
}

function usePublishedCheckpoint(binding: PublishedRuntimeBinding | null, ready: PublishedRuntimeBinding | null,
  runtime: RuntimeOwner | null, pinned: NappletDescriptor, {active, closeCheck, idleCheck}: Pick<Props, 'active' | 'closeCheck' | 'idleCheck'>,
  error: string | null, setError: (message: string) => void) {
  const checkpoint = binding?.checkpoint;
  const checkpointCommand = useSyncExternalStore(checkpoint?.subscribe ?? noCheckpointSubscription, checkpoint?.getSnapshot ?? noCheckpoint);
  const isRestoring = checkpoint?.restoring() === true;
  useLayoutEffect(() => {
    if (!binding || binding !== ready || !checkpoint || error) return;
    return watchCheckpoint(binding, !active && !closeCheck,
      () => runtime?.canSuspend(pinned) === true, () => setError(publishedOpenFailureText(new PublishedOpenError('restore'))));
  }, [ready, binding, checkpoint, active, closeCheck, isRestoring, runtime, pinned, error, setError]);
  // The host answers one command at a time. A guest with checkpoint support needs no background check.
  const background = checkpoint ? checkpointCommand : idleCheck;
  return {hostCheck: (isRestoring ? checkpointCommand : closeCheck || background) || '', isRestoring};
}

function OpeningState({waiting, onCancel}: {waiting: AbortController | null; onCancel(): void}) {
  const {styles, colors} = useShellStyles(createStyles);
  if (waiting) return <View style={styles.center}>
    <Text accessibilityLiveRegion="polite" style={styles.heading}>Waiting for connection…</Text>
    <Pressable accessibilityRole="button" style={styles.action} onPress={onCancel}>
      <Text style={styles.actionText}>Cancel</Text>
    </Pressable>
  </View>;
  return <View style={styles.center}>
    <ActivityIndicator color={colors.accent} />
    <Text accessibilityLiveRegion="polite" style={styles.heading}>Opening napplet…</Text>
    <Text style={styles.detail}>Checking the saved version and its access.</Text>
  </View>;
}

function PublishedNappletHost({ session, onHostEvent, onZoomTarget, idleCheck, ...props }: Props) {
  const {zoomRef, zoomReady, clearZoomTarget, zoomReply, zoomNativeProps} = useNativeZoomTarget(session.id, props.active === true, onZoomTarget);
  const { styles, colors } = useShellStyles(createStyles);
  const runtime = useContext(RuntimeContext);
  const [pinned] = useState(() => session);
  const [waiting, setWaiting] = useState<AbortController | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [binding, setBinding] = useState<PublishedRuntimeBinding | null>(null);
  const audio = useContext(ShellAudioContext);
  const [ready, setReady] = useState<PublishedRuntimeBinding | null>(null);
  const [review, setReview] = useState<NappletConsentReview | null>(null);
  const [error, setError] = useState<string | null>(null);
  useLayoutEffect(() => {
    if (binding && !error) return () => audio?.clear(binding);
  }, [audio, binding, error]);
  const {hostCheck, isRestoring} = usePublishedCheckpoint(binding, ready, runtime, pinned, {...props, idleCheck}, error, setError);
  const decision = useRef<((answer: ReviewAnswer) => void) | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    let mounted = true;
    let opened: PublishedRuntimeBinding | null = null;
    if (runtime) void runtime.openPublished(pinned, controller.signal, request => new Promise<ReviewAnswer>(resolve => {
      if (!mounted || controller.signal.aborted) { resolve(false); return; }
      decision.current = resolve;
      setReview(request);
    }), paused => {
      if (mounted && !controller.signal.aborted) setWaiting(paused ? controller : null);
    }).then(value => {
      if (!mounted || controller.signal.aborted) { value.revoke(); return; }
      opened = value;
      setBinding(value);
    }).catch(error => { if (mounted && !controller.signal.aborted) setError(publishedOpenFailureText(error, 'saved-pin')); });
    return () => {
      mounted = false;
      controller.abort();
      decision.current?.(false);
      decision.current = null;
      opened?.revoke();
    };
  }, [attempt, runtime, pinned]);
  const decide = useCallback((answer: ReviewAnswer) => {
    decision.current?.(answer);
    decision.current = null;
    setReview(null);
  }, []);
  const receive = useCallback((event: NativeSyntheticEvent<NativeEvent>) => {
    const message = event.nativeEvent;
    if (message.sessionId !== session.id || !binding) return;
    if (message.type === 'neighbor-busy') {
      binding.neighborBusy?.(message.generation);
      return;
    }
    if (message.type === 'shell-audio') { audio?.receive(binding, message); return; }
    if (zoomReply(message)) return;
    if (message.type === 'capability') { binding.receive(message); return; }
    if (message.type === 'ready' && message.generation) {
      try {
        binding.ready(message.generation);
        zoomReady(message.generation);
        setReady(binding);
        if (binding.checkpoint?.restoring()) return;
      } catch { return; }
    }
    if (message.type === 'close-check' && (message.id.startsWith('resume-') || message.id.startsWith('restore-'))) {
      const restoring = binding.checkpoint?.restoring() === true;
      if (!binding.checkpoint?.receive(message) || !restoring) return;
      if (binding.checkpoint.restoring()) {binding.revoke(); setError(publishedOpenFailureText(new PublishedOpenError('restore'))); return;}
      onHostEvent({...event, nativeEvent: {type: 'ready', sessionId: session.id, generation: message.generation}});
      return;
    }
    if (message.type === 'error') {
      try { binding.hostFailed?.(message.code, confirmedExit(message) ? message.rendererExit : undefined); } catch { /* This document may already have closed. */ }
      clearZoomTarget(); binding.revoke(); setError(publishedOpenFailureText(new PublishedOpenError('startup')));
    }
    onHostEvent(event as NativeSyntheticEvent<HostEvent>);
  }, [audio, binding, onHostEvent, session.id, zoomReady, clearZoomTarget, zoomReply]);
  if (NativeHost === null) return <Text>Napplet execution is available in the Android and iOS builds.</Text>;
  return <View style={[props.style, styles.container]}>
    {binding && !error ? <NativeHost {...props} {...zoomNativeProps} closeCheck={hostCheck} ref={zoomRef}
      importantForAccessibility={isRestoring ? 'no-hide-descendants' : 'auto'} accessibilityElementsHidden={isRestoring}
      style={styles.fill} active={props.active} publishedArtifact={binding.publishedArtifact} onHostEvent={receive} /> :
      error || !runtime ? <ScrollView contentContainerStyle={styles.failure}><Text accessibilityRole="header" style={styles.heading}>Couldn’t open {session.title}</Text><Text testID="published-open-failure" accessibilityLiveRegion="polite" style={styles.detail}>{error ?? publishedOpenFailureText(new PublishedOpenError('unavailable'))}</Text>
        <Pressable accessibilityRole="button" testID={`published-retry-${session.id}`} onPress={() => { setBinding(null); setError(null); setAttempt(value => value + 1); }} style={styles.action}><Text style={styles.actionText}>Try again</Text></Pressable>
        <FailedPinUpdate session={pinned} active={props.active} inputBlocked={props.inputBlocked} />
      </ScrollView> :
        <OpeningState waiting={waiting} onCancel={() => {
          waiting?.abort();
          setWaiting(null);
          setError('Opening cancelled.');
        }} />}
    {isRestoring && !error && <View style={[StyleSheet.absoluteFill, styles.restoring]}>
      <ActivityIndicator color={colors.accent} /><Text accessibilityLiveRegion="polite" style={styles.heading}>Restoring draft…</Text>
    </View>}
    {review && <PublishedLaunchReview target={{...review, requiredDomains: review.domains}}
      ids={{review: `published-review-${session.id}`, approve: `published-approve-${session.id}`, cancel: `published-reject-${session.id}`}}
      changesAccess={!review.accessGranted} savedData={review.savedData} onAccept={ownData => decide(reviewAnswer(true, ownData))} onCancel={() => decide(false)} />}
  </View>;
}

const createStyles = (colors: ShellPalette, fonts: ShellFonts) => StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.background }, fill: { flex: 1 }, center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 16, padding: 20 },
  failure: { flexGrow: 1, justifyContent: 'center', gap: 16, padding: 24, alignSelf: 'center', width: '100%', maxWidth: 540 },
  restoring: { justifyContent: 'center', alignItems: 'center', backgroundColor: colors.background, gap: 16 },
  detail: { fontFamily: fonts.body, color: colors.muted, fontSize: 15, textAlign: 'center' },
  heading: { fontFamily: fonts.strong, color: colors.text, fontSize: 26, textAlign: 'center', },
  action: { minHeight: 48, borderRadius: 12, paddingVertical: 12, backgroundColor: colors.primary, paddingHorizontal: 16, alignItems: 'center', justifyContent: 'center' },
  actionText: { fontFamily: fonts.strong, color: colors.onPrimary, fontSize: 16 },
});
