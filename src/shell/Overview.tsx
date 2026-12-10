import { forwardRef, useCallback, useImperativeHandle, useMemo, useRef } from 'react';
import { AccessibilityInfo, FlatList, StyleSheet, Text, View, useWindowDimensions, type TextInstance, type ViewInstance } from 'react-native';
import { ShellPressable as Pressable } from './ShellPressable';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, { useAnimatedScrollHandler, useAnimatedStyle, type SharedValue } from 'react-native-reanimated';
import { OVERVIEW_TOP_INSET } from './motion';
import { OverviewCard } from './OverviewCard';
import { createOverviewScrollRestorer, overviewScrollOffset } from './overview-scroll';
import type { OverviewGeometry, CardMeasurement, Size } from './motion';
import type { NappletDescriptor } from './workspace';
import { displayFontSize, useShellStyles, type ShellPalette, type ShellFonts } from './theme';

export interface OverviewHandle { focusCard: (id: string | null) => void; revealCard: (id: string | null) => void }
interface Props {
  loaded: ReadonlySet<string>;
  sessions: readonly NappletDescriptor[];
  geometry: OverviewGeometry;
  size: Size;
  visible: boolean;
  busy: boolean;
  focusedId: string | null;
  progress: SharedValue<number>;
  scrollY: SharedValue<number>;
  swipeId: SharedValue<string | null>;
  swipeY: SharedValue<number>;
  pending: ReadonlySet<string>;
  onFocus: (id: string) => void;
  onActions: (id: string) => void;
  onDiagnostics: (id: string) => void;
  onClose: (id: string) => void;
  onHome: () => void;
  onDragEnd: (id: string, cardBottom: number | null) => void;
  onMeasure: (id: string, measurement: CardMeasurement) => void;
}
function focusView(view: ViewInstance | TextInstance | null | undefined) {
  if (!view) return;
  view.focus();
  AccessibilityInfo.sendAccessibilityEvent(view, 'focus');
}
const sessionKey = (session: NappletDescriptor): string => session.id;

/** Only transparent controls virtualize; the live native views stay in WorkspaceStage. */
export const Overview = forwardRef<OverviewHandle, Props>(function Overview({ loaded, sessions, geometry, size, visible, busy, focusedId, progress, scrollY, swipeId, swipeY, pending, onFocus, onActions, onDiagnostics, onClose, onHome, onDragEnd, onMeasure }, ref) {
  const { styles } = useShellStyles(createStyles);
  const { fontScale } = useWindowDimensions();
  const scroll = useRef<FlatList<NappletDescriptor>>(null);
  const heading = useRef<TextInstance>(null);
  const cardRefs = useRef(new Map<string, ViewInstance>());
  const inactive = busy || !visible;
  const scrollGesture = useMemo(() => Gesture.Native().enabled(!inactive), [inactive]);
  const setCardRef = useCallback((id: string, view: ViewInstance | null) => {
    if (view) cardRefs.current.set(id, view); else cardRefs.current.delete(id);
  }, []);
  const restoreScroll = useMemo(() => createOverviewScrollRestorer(), []);
  const revealCard = useCallback((id: string | null) => {
    const index = sessions.findIndex(session => session.id === id);
    const next = overviewScrollOffset(geometry, index, scrollY.get(), size.height);
    scroll.current?.scrollToOffset({ offset: next, animated: false });
    scrollY.set(next);
  }, [geometry, scrollY, sessions, size.height]);
  useImperativeHandle(ref, () => ({
    focusCard: id => focusView(cardRefs.current.get(id ?? focusedId ?? sessions[0]?.id ?? '') ?? heading.current),
    revealCard,
  }), [focusedId, revealCard, sessions]);
  const opacity = useAnimatedStyle(() => ({ opacity: progress.get() }));
  const onScroll = useAnimatedScrollHandler(event => { scrollY.set(event.contentOffset.y); });
  const cardHeight = geometry.cards[0]?.height ?? 0;
  const stride = cardHeight + geometry.captionHeight + 20;
  const renderCard = useCallback(({ item, index }: { item: NappletDescriptor; index: number }) => (
    <OverviewCard session={item} loaded={loaded.has(item.id)} rect={geometry.cards[index]} captionHeight={geometry.captionHeight}
      busy={inactive} selected={focusedId === item.id} pending={pending.has(item.id)} swipeId={swipeId} swipeY={swipeY} scrollGesture={scrollGesture}
      setRef={setCardRef} onFocus={onFocus} onClose={onClose} onActions={onActions} onDiagnostics={onDiagnostics} onDragEnd={onDragEnd} onMeasure={onMeasure} />
  ), [loaded, inactive, focusedId, geometry, onActions, onDiagnostics, onClose, onDragEnd, onFocus, onMeasure, pending, scrollGesture, setCardRef, swipeId, swipeY]);
  return <Animated.View style={[StyleSheet.absoluteFill, styles.layer, opacity]} pointerEvents={visible && !busy ? 'auto' : 'none'} accessibilityElementsHidden={!visible} importantForAccessibility={visible ? 'auto' : 'no-hide-descendants'}>
    <GestureDetector gesture={scrollGesture}>
      <Animated.FlatList ref={scroll} data={sessions} numColumns={geometry.columns} keyExtractor={sessionKey} testID="napplet-overview"
        initialNumToRender={6} windowSize={5} removeClippedSubviews={false} scrollEnabled={visible && !busy}
        onLayout={() => restoreScroll('layout', () => revealCard(focusedId))}
        onContentSizeChange={() => restoreScroll('content', () => revealCard(focusedId))}
        onScroll={onScroll} scrollEventThrottle={16} bounces={false} overScrollMode="never" keyboardShouldPersistTaps="handled"
        {...(geometry.columns === 2 && { columnWrapperStyle: styles.row })} contentContainerStyle={[styles.grid, { minHeight: geometry.contentHeight }]}
        getItemLayout={(_data, row) => ({ index: row, length: stride, offset: OVERVIEW_TOP_INSET + row * stride })}
        ListEmptyComponent={<View style={[styles.empty, { marginTop: Math.min(size.height * 0.12, 72) }]}>
          <Text ref={heading} accessibilityRole="header" style={[styles.emptyTitle, { fontSize: displayFontSize(30, fontScale) }]}>No open napplets</Text>
          <Text style={styles.emptyDetail}>Open a pinned napplet from Home.</Text>
          <Pressable accessibilityRole="button" testID="empty-open-napplet" onPress={onHome} style={styles.emptyButton}><Text style={styles.emptyButtonText}>Go to Home</Text></Pressable>
        </View>}
        renderItem={renderCard} />
    </GestureDetector>
  </Animated.View>;
});
const createStyles = (colors: ShellPalette, fonts: ShellFonts) => StyleSheet.create({
  grid: { paddingHorizontal: 12, paddingTop: OVERVIEW_TOP_INSET, paddingBottom: 24 },
  layer: { zIndex: 10 }, row: { gap: 16 },
  empty: { padding: 20, gap: 12, borderRadius: 20, borderWidth: 1, borderColor: colors.subtle, backgroundColor: colors.surface },
  emptyTitle: { fontFamily: fonts.strong, color: colors.text },
  emptyDetail: { fontFamily: fonts.body, fontSize: 17, lineHeight: 25, color: colors.muted },
  emptyButton: { alignSelf: 'flex-start', justifyContent: 'center', alignItems: 'center', backgroundColor: colors.primary, borderRadius: 12, paddingHorizontal: 16, paddingVertical: 10, marginTop: 4 },
  emptyButtonText: { fontFamily: fonts.strong, color: colors.onPrimary, fontSize: 16 },
});
