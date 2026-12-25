import {randomUUID} from 'expo-crypto';
import {Image} from 'expo-image';
import {useCallback, useContext, useEffect, useLayoutEffect, useState, useSyncExternalStore} from 'react';
import {Alert, AppState, StyleSheet, Text, View, useWindowDimensions} from 'react-native';
import {neighborLink} from '../neighbor/native';
import {RuntimeContext} from '../runtime/RuntimeContext';
import type {NearbySigningStatus} from '../security/nearby-signing';
import {outlineIconUri} from './access-icon';
import {useApprovalService} from './ApprovalContext';
import {OwnerContext} from './IdentityOwnerContext';
import {NearbySheet} from './NearbySheet';
import {ShellPressable} from './ShellPressable';
import {useShellStyles, type ShellFonts, type ShellPalette} from './theme';
import {homeVisible} from './pins';
import type {ReviewSlot} from './review-slot';
import type {NappletDescriptor, Workspace} from './workspace';

const emptySubscribe = () => () => undefined;
const emptySnapshot = () => null;
type Request = {
  id: string; origin: {sessionId: string; generation: string; epoch: number};
  current(): boolean;
};

function useSessionStrip(sessionId: string | undefined, generation: string | null) {
  const approvals = useApprovalService();
  const subscribe = useCallback((listener: () => void) => approvals?.subscribe(listener) ?? emptySubscribe(), [approvals]);
  const status = useSyncExternalStore(subscribe, () => approvals?.getSnapshot().sessionSigning ?? null);
  const linkSession = status?.linkSession;
  useEffect(() => {
    if (!linkSession || !approvals) return;
    const refresh = () => approvals.refresh();
    const stop = neighborLink.observeState(refresh);
    refresh();
    return stop;
  }, [approvals, linkSession]);
  if (!approvals || !status || status.sessionId !== sessionId || status.generation !== generation) return null;
  return <SigningStrip status={status} stop={() => approvals.stopSessionSigning()} />;
}

/** The same lifetime owns both reservation and release, even across guest replacement. */
function usePairingSlot(slot: ReviewSlot | undefined, request: Request | null, dismiss: () => void) {
  const review = useSyncExternalStore(slot?.subscribe ?? emptySubscribe, slot?.getSnapshot ?? emptySnapshot);
  useLayoutEffect(() => {
    if (!request) return;
    if (slot && !slot.reserve('neighbor', request)) { dismiss(); return; }
    // An OS permission prompt may temporarily suspend the presentation slot.
    const subscription = AppState.addEventListener('change', state => {
      if (state === 'background') dismiss();
      if (state === 'active' && slot && !slot.reserve('neighbor', request)) dismiss();
    });
    return () => { subscription.remove(); slot?.release('neighbor', request.id); };
  }, [request, slot, dismiss]);
  const taken = review !== null && (review.lane !== 'neighbor' || review.item.id !== request?.id);
  const held = !slot || (!!review && !taken) || AppState.currentState === 'inactive';
  return {taken, held};
}

function usePairing(focused: NappletDescriptor | undefined, generation: string | null, blocked: boolean, dismissKeyboard: () => void) {
  const owner = useContext(OwnerContext);
  const runtime = useContext(RuntimeContext);
  const [request, setRequest] = useState<Request | null>(null);
  const dismiss = useCallback(() => setRequest(null), []);
  const {taken, held} = usePairingSlot(owner?.reviewSlot, request, dismiss);
  const available = !blocked && !taken && !!owner && !!focused && !!generation;
  const visible = available && request?.origin.generation === generation && request.origin.sessionId === focused.id;
  if (request && !visible) setRequest(null);
  function open() {
    if (!available || request || AppState.currentState !== 'active') return;
    const {session} = owner.transition.getSnapshot();
    const next: Request = {
      id: randomUUID(), origin: {sessionId: focused.id, generation, epoch: session.epoch},
      current() {
        const state = owner.transition.getSnapshot();
        const {workspace} = session.workspace.getSnapshot();
        return state.phase === 'ready' && state.session === session && !workspace.overview && !workspace.home &&
          workspace.focusedId === focused.id && runtime?.neighborGeneration?.(focused) === generation &&
          AppState.currentState !== 'background';
      },
    };
    if (!next.current()) return;
    dismissKeyboard();
    setRequest(next);
  }
  return {
    action: owner && generation ? <NearbyButton disabled={!available || !!request} open={open} /> : null,
    sheet: visible && held && <NearbySheet current={request.current} transition={owner.transition} dismiss={dismiss} />,
  };
}

export function useWorkspaceNearby(workspace: Workspace, focused: NappletDescriptor | undefined, panelOpen: boolean,
  navigationBlocked: boolean, dragging: boolean, dismissKeyboard: () => void) {
  const runtime = useContext(RuntimeContext);
  const guest = workspace.overview || homeVisible(workspace) ? undefined : focused;
  const generation = useSyncExternalStore(runtime?.subscribeNeighborAccess ?? emptySubscribe,
    () => guest?.source === 'published' ? runtime?.neighborGeneration?.(guest) ?? null : null);
  const strip = useSessionStrip(guest?.id, generation);
  const pairing = usePairing(guest, generation, panelOpen || navigationBlocked || dragging || !!strip, dismissKeyboard);
  return {strip, action: strip ? null : pairing.action, sheet: pairing.sheet,
    obscured: panelOpen || !!pairing.sheet, reserved: !!(strip || pairing.action)};
}

function NearbyButton({disabled, open}: {disabled: boolean; open(): void}) {
  const {styles, colors} = useShellStyles(createStyles);
  const {width, fontScale} = useWindowDimensions();
  const radio = 'M5 5a10 10 0 0 0 0 14 M8 8a6 6 0 0 0 0 8 M19 5a10 10 0 0 1 0 14 M16 8a6 6 0 0 1 0 8 M14 12a2 2 0 1 1-4 0 2 2 0 1 1 4 0';
  return <ShellPressable testID="shell-nearby" accessibilityRole="button" accessibilityLabel="Nearby" style={styles.action}
    disabled={disabled} onPress={open}>
    {width < 360 || fontScale > 1.25 ? <Image accessible={false} source={{uri: outlineIconUri(radio, colors.accent)}} style={styles.icon} />
      : <Text style={styles.label}>Nearby</Text>}
  </ShellPressable>;
}

function SigningStrip({status, stop}: {status: NearbySigningStatus; stop(): void}) {
  const {styles} = useShellStyles(createStyles);
  function end() {
    stop();
    void neighborLink.closeSession(status.linkSession).catch(() =>
      Alert.alert('Couldn’t end the link', 'Open Nearby to check the connection.'));
  }
  return <View testID="nearby-signing" style={styles.strip}>
    <Text style={styles.status}>Session signing on · {status.count} signed</Text>
    <ShellPressable accessibilityRole="button" testID="nearby-stop-signing" onPress={stop} style={styles.action}>
      <Text style={styles.label}>Stop signing</Text>
    </ShellPressable>
    <ShellPressable accessibilityRole="button" testID="nearby-end-link" onPress={end} style={styles.action}>
      <Text style={styles.label}>End link</Text>
    </ShellPressable>
  </View>;
}

const createStyles = (colors: ShellPalette, fonts: ShellFonts) => StyleSheet.create({
  strip: {flexShrink: 1, paddingHorizontal: 10, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', backgroundColor: colors.surface},
  status: {flexGrow: 1, flexBasis: 116, fontFamily: fonts.medium, color: colors.text, fontSize: 14},
  action: {minHeight: 48, minWidth: 48, paddingHorizontal: 8, alignItems: 'center', justifyContent: 'center'},
  icon: {width: 24, height: 24},
  label: {color: colors.accent, fontFamily: fonts.strong, fontSize: 15},
});
