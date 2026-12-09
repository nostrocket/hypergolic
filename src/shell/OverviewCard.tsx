import { useCallback } from 'react';
import { StyleSheet, Text, View, type ViewInstance } from 'react-native';
import { ShellPressable as Pressable } from './ShellPressable';
import { Gesture, GestureDetector, type GestureTouchEvent, type LegacyGestureStateManager as GestureStateManager } from 'react-native-gesture-handler';
import Animated, { useAnimatedStyle, useSharedValue, type SharedValue } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';
import { clamp, OVERVIEW_RADIUS, shouldCloseCard, wantsCardClose, type Drag, type Rect, type CardMeasurement } from './motion';
import type { NappletDescriptor } from './workspace';
import { useShellStyles, type ShellPalette, type ShellFonts } from './theme';
import { cardDragFromTouch, releasedCardTouch, isCardTapRelease, type CardTouchOrigin, type CardTouchPoint } from './cardTouch';

interface Props {
  singleColumn: boolean;
  loaded: boolean;
  session: NappletDescriptor;
  rect: Rect;
  captionHeight: number;
  busy: boolean;
  selected: boolean;
  pending: boolean;
  swipeId: SharedValue<string | null>;
  swipeY: SharedValue<number>;
  scrollGesture: ReturnType<typeof Gesture.Native>;
  onFocus: (id: string) => void;
  onDiagnostics: (id: string) => void;
  onClose: (id: string) => void;
  onDragEnd: (id: string, cardBottom: number | null) => void;
  onMeasure: (id: string, measurement: CardMeasurement) => void;
  setRef: (id: string, view: ViewInstance | null) => void;
}

export function OverviewCard({ session, singleColumn, loaded, rect, captionHeight, busy, selected, pending, swipeId, swipeY, scrollGesture, onFocus, onDiagnostics, onClose, onDragEnd, onMeasure, setRef }: Props) {
  const { styles } = useShellStyles(createStyles);
  const { id, title } = session;
  const tapOrigin = useSharedValue<CardTouchPoint | null>(null);
  const tapAccepted = useSharedValue(false);
  const tapCancelled = useSharedValue(false);
  const dragging = useSharedValue(false);
  const cancelled = useSharedValue(false);
  const finalized = useSharedValue(true);
  const releaseAccepted = useSharedValue(false);
  const origin = useSharedValue<CardTouchOrigin | null>(null);
  const travel = useSharedValue<Drag>({ dx: 0, dy: 0, vx: 0, vy: 0, touches: 1 });
  const cancel = useCallback((manager: GestureStateManager) => {
    'worklet';
    cancelled.set(true); releaseAccepted.set(false);
    // End an active manual recognizer through its supported API; finalized rejects
    // this cancelled sequence. Pending recognizers simply fail, releasing scrolling.
    if (dragging.get()) manager.end(); else manager.fail();
  }, [cancelled, dragging, releaseAccepted]);
  const move = useCallback((event: GestureTouchEvent, manager: GestureStateManager) => {
    'worklet';
    const touch = event.allTouches.length === 1 ? event.allTouches[0] : undefined;
    const now = Date.now();
    const drag = cardDragFromTouch(origin.get(), touch, now, event.numberOfTouches);
    if (!drag || cancelled.get()) { cancel(manager); return; }
    travel.set(drag);
    if (dragging.get()) swipeY.set(clamp(drag.dy, -160, 0));
    else if (wantsCardClose(drag)) manager.activate();
    else if (Math.max(Math.abs(drag.dx), Math.abs(drag.dy)) > 12) manager.fail();
  }, [cancel, cancelled, dragging, origin, swipeY, travel]);
  const down = useCallback((event: GestureTouchEvent, manager: GestureStateManager) => {
    'worklet';
    const touch = event.allTouches.length === 1 ? event.allTouches[0] : undefined;
    if (swipeId.get() !== null || origin.get() !== null || event.numberOfTouches !== 1 || !touch) { cancel(manager); return; }
    origin.set({ id: touch.id, x: touch.absoluteX, y: touch.absoluteY, time: Date.now() });
    dragging.set(false); cancelled.set(false); finalized.set(false); releaseAccepted.set(false);
    travel.set({ dx: 0, dy: 0, vx: 0, vy: 0, touches: 1 });
  }, [cancel, cancelled, dragging, finalized, origin, releaseAccepted, swipeId, travel]);
  const up = useCallback((event: GestureTouchEvent, manager: GestureStateManager) => {
    'worklet';
    const drag = releasedCardTouch(origin.get(), event.changedTouches, event.numberOfTouches, Date.now(), cancelled.get());
    // Manual events have no native pan velocity. Both admission and the short
    // release criterion use travel / elapsed time from the original touch.
    releaseAccepted.set(dragging.get() && drag !== null && shouldCloseCard(drag));
    if (drag) travel.set(drag);
    if (dragging.get()) manager.end(); else manager.fail();
  }, [cancelled, dragging, origin, releaseAccepted, travel]);
  const cardBottom = rect.y + rect.height + captionHeight;
  const pan = Gesture.Manual().enabled(!busy)
    .blocksExternalGesture(scrollGesture).shouldCancelWhenOutside(false)
    .onTouchesDown(down)
    .onTouchesMove(move)
    .onStart(() => {
      dragging.set(true); swipeId.set(id); swipeY.set(clamp(travel.get().dy, -160, 0));
    })
    .onTouchesUp(up)
    .onTouchesCancelled(() => {
      cancelled.set(true); releaseAccepted.set(false);
    })
    .onFinalize((_event, success) => {
      if (finalized.get()) return;
      finalized.set(true);
      const wasDragging = dragging.get();
      const close = success && wasDragging && !cancelled.get() && releaseAccepted.get();
      dragging.set(false); origin.set(null); releaseAccepted.set(false);
      if (wasDragging) scheduleOnRN(onDragEnd, id, close ? cardBottom : null);
    });
  const tap = Gesture.Tap().enabled(!busy).maxDistance(8).requireExternalGestureToFail(pan)
    .onTouchesDown((event, manager) => {
      const point = event.allTouches.length === 1 ? event.allTouches[0] : undefined;
      if (tapOrigin.get() !== null || event.numberOfTouches !== 1 || !point) {
        tapCancelled.set(true); tapAccepted.set(false); manager.fail(); return;
      }
      tapOrigin.set({ id: point.id, absoluteX: point.absoluteX, absoluteY: point.absoluteY });
      tapCancelled.set(false); tapAccepted.set(false);
    })
    .onTouchesUp((event, manager) => {
      tapAccepted.set(!tapCancelled.get() && isCardTapRelease(tapOrigin.get(), event.changedTouches, event.numberOfTouches));
      if (!tapAccepted.get()) manager.fail();
    })
    .onTouchesCancelled(() => { tapCancelled.set(true); tapAccepted.set(false); })
    .onEnd((_event, success) => { if (success && tapAccepted.get() && !tapCancelled.get()) scheduleOnRN(onFocus, id); })
    .onFinalize(() => { tapOrigin.set(null); tapAccepted.set(false); });
  const movement = useAnimatedStyle(() => ({ transform: [{ translateY: swipeId.get() === id ? swipeY.get() : 0 }] }));
  return <GestureDetector gesture={pan}>
    <Animated.View
      style={[styles.card, singleColumn ? styles.fullRow : { width: rect.width }, { height: rect.height + captionHeight }, movement]}>
      <GestureDetector gesture={tap}><View accessible focusable accessibilityState={{ disabled: busy, selected }} onLayout={({ nativeEvent }) => onMeasure(id, { expected: rect, actual: { ...rect, width: nativeEvent.layout.width, height: nativeEvent.layout.height } })} ref={view => setRef(id, view)} testID={`overview-card-${id}`} accessibilityRole="button" accessibilityLabel={`Open ${title}`}
        accessibilityValue={pending ? { text: 'Approval waiting' } : undefined}
        accessibilityHint={loaded ? "This napplet is loaded. Swipe quickly upward to close it." : "Loads this napplet. Swipe quickly upward to close it."}
        accessibilityActions={[{ name: 'activate', label: `Open ${title}` }, { name: 'close', label: `Close ${title}` }]}
        onAccessibilityTap={() => { if (!busy) onFocus(id); }}
        onAccessibilityAction={({ nativeEvent }) => {
          if (busy) return;
          if (nativeEvent.actionName === 'close') onClose(id);
          else if (nativeEvent.actionName === 'activate') onFocus(id);
        }}
        style={[styles.previewTarget, { width: rect.width, height: rect.height }, selected && styles.selected]}>
          {pending && <Text style={styles.pending}>Approval waiting</Text>}
        </View></GestureDetector>
      <View style={[styles.caption, { height: captionHeight }]}>
        <Text numberOfLines={2} style={styles.cardTitle}>{title}</Text>
        <View style={styles.tools}>
          <View style={styles.state}>{selected && <Text style={styles.current}>Selected</Text>}</View>
          {session.source === 'published' && <Pressable accessibilityRole="button" accessibilityLabel={`Diagnostics for ${title}`} onPress={() => onDiagnostics(id)} disabled={busy} style={styles.close}><Text accessible={false} style={styles.closeMark}>ⓘ</Text></Pressable>}
          <Pressable testID={`overview-close-${id}`} accessibilityRole="button" accessibilityLabel={`Close ${title}`} onPress={() => onClose(id)} disabled={busy} style={styles.close}>
            <Text style={styles.closeMark} accessible={false}>×</Text>
          </Pressable>
        </View>
      </View>
    </Animated.View>
  </GestureDetector>;
}
const createStyles = (colors: ShellPalette, fonts: ShellFonts) => StyleSheet.create({
  card: { marginBottom: 20 }, fullRow: { width: '100%' },
  previewTarget: { alignSelf: 'center', alignItems: 'flex-start', borderRadius: OVERVIEW_RADIUS, borderWidth: 1, borderColor: colors.border },
  selected: { borderWidth: 2.5, borderColor: colors.accent },
  pending: { margin: 8, paddingHorizontal: 8, paddingVertical: 3, borderRadius: 8, backgroundColor: colors.surface, fontFamily: fonts.medium, color: colors.accent, fontSize: 13 },
  caption: { paddingHorizontal: 3, paddingTop: 6, justifyContent: 'space-between' },
  cardTitle: { fontFamily: fonts.strong, fontSize: 17, lineHeight: 21, color: colors.text },
  tools: { flexDirection: 'row', alignItems: 'center' }, state: { flex: 1 },
  current: { fontFamily: fonts.medium, fontSize: 13, color: colors.accent },
  close: { justifyContent: 'center', alignItems: 'center', borderRadius: 12 },
  closeMark: { fontFamily: fonts.body, fontSize: 23, color: colors.muted },
});
