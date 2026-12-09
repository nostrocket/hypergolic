import { forwardRef, useCallback, useImperativeHandle, useMemo, useRef } from 'react';
import { AccessibilityInfo, FlatList, StyleSheet, Text, View, useWindowDimensions, type TextInstance, type ViewInstance } from 'react-native';
import { ShellPressable as Pressable } from './ShellPressable';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, { useAnimatedScrollHandler, useAnimatedStyle, type SharedValue } from 'react-native-reanimated';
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
  onDiagnostics: (id: string) => void;
  onClose: (id: string) => void;
  onOpen: () => void;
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
export const Overview = forwardRef<OverviewHandle, Props>(function Overview({ loaded, sessions, geometry, size, visible, busy, focusedId, progress, scrollY, swipeId, swipeY, pending, onFocus, onDiagnostics, onClose, onOpen, onDragEnd, onMeasure }, ref) {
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
    focusCard: id => focusView(id ? cardRefs.current.get(id) ?? heading.current : heading.current),
    revealCard,
  }), [revealCard]);
  const opacity = useAnimatedStyle(() => ({ opacity: progress.get() }));
  const onScroll = useAnimatedScrollHandler(event => { scrollY.set(event.contentOffset.y); });
  const headerHeight = geometry.cards[0]?.y ?? 72;
  const cardHeight = geometry.cards[0]?.height ?? 0;
  const stride = cardHeight + geometry.captionHeight + 20;
  const renderCard = useCallback(({ item, index }: { item: NappletDescriptor; index: number }) => (
    <OverviewCard singleColumn={geometry.columns === 1} session={item} loaded={loaded.has(item.id)} rect={geometry.cards[index]} captionHeight={geometry.captionHeight}
      busy={inactive} selected={focusedId === item.id} pending={pending.has(item.id)} swipeId={swipeId} swipeY={swipeY} scrollGesture={scrollGesture}
      setRef={setCardRef} onFocus={onFocus} onClose={onClose} onDiagnostics={onDiagnostics} onDragEnd={onDragEnd} onMeasure={onMeasure} />
  ), [loaded, inactive, focusedId, geometry, onDiagnostics, onClose, onDragEnd, onFocus, onMeasure, pending, scrollGesture, setCardRef, swipeId, swipeY]);
  return <Animated.View style={[StyleSheet.absoluteFill, styles.layer, opacity]} pointerEvents={visible && !busy ? 'auto' : 'none'} accessibilityElementsHidden={!visible} importantForAccessibility={visible ? 'auto' : 'no-hide-descendants'}>
    <GestureDetector gesture={scrollGesture}>
      <Animated.FlatList ref={scroll} data={sessions} numColumns={geometry.columns} keyExtractor={sessionKey} testID="napplet-overview"
        initialNumToRender={6} windowSize={5} removeClippedSubviews={false} scrollEnabled={visible && !busy}
        onLayout={() => restoreScroll('layout', () => revealCard(focusedId))}
        onContentSizeChange={() => restoreScroll('content', () => revealCard(focusedId))}
        onScroll={onScroll} scrollEventThrottle={16} bounces={false} overScrollMode="never" keyboardShouldPersistTaps="handled"
        {...(geometry.columns === 2 && { columnWrapperStyle: styles.row })} contentContainerStyle={{ minHeight: geometry.contentHeight, paddingHorizontal: 12, paddingBottom: 24 }}
        getItemLayout={(_data, row) => ({ index: row, length: stride, offset: headerHeight + row * stride })}
        ListHeaderComponent={sessions.length > 0 ? <View style={[styles.headingRow, { height: headerHeight }]}>
          <Text ref={heading} accessibilityRole="header" style={styles.heading}>All napplets</Text>
          <Pressable accessibilityRole="button" accessibilityLabel="Discover napplets" testID="overview-open" onPress={onOpen} style={styles.open}><Text style={styles.openText}>Discover</Text></Pressable>
        </View> : undefined}
        ListEmptyComponent={<View style={[styles.empty, { marginTop: Math.min(size.height * 0.12, 72) }]}>
          <Text accessibilityRole="header" style={[styles.emptyTitle, { fontSize: displayFontSize(30, fontScale) }]}>No open napplets</Text>
          <Text style={styles.emptyDetail}>Open a napplet from Discover, or return to Home for your pins.</Text>
          <Pressable accessibilityRole="button" testID="empty-open-napplet" onPress={onOpen} style={styles.emptyButton}><Text style={styles.emptyButtonText}>Discover napplets</Text></Pressable>
        </View>}
        renderItem={renderCard} />
    </GestureDetector>
  </Animated.View>;
});
const createStyles = (colors: ShellPalette, fonts: ShellFonts) => StyleSheet.create({
  layer: { zIndex: 10 }, row: { gap: 16 },
  headingRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
  heading: { fontFamily: fonts.strong, fontSize: 22, color: colors.text, flexShrink: 1 },
  open: { justifyContent: 'center', alignItems: 'center', paddingHorizontal: 14, borderWidth: 1, borderColor: colors.subtle, borderRadius: 12, backgroundColor: colors.surface },
  openText: { fontFamily: fonts.medium, color: colors.accent, fontSize: 16 },
  empty: { padding: 20, gap: 12, borderRadius: 20, borderWidth: 1, borderColor: colors.subtle, backgroundColor: colors.surface },
  emptyTitle: { fontFamily: fonts.strong, color: colors.text },
  emptyDetail: { fontFamily: fonts.body, fontSize: 17, lineHeight: 25, color: colors.muted },
  emptyButton: { alignSelf: 'flex-start', justifyContent: 'center', alignItems: 'center', backgroundColor: colors.primary, borderRadius: 12, paddingHorizontal: 16, paddingVertical: 10, marginTop: 4 },
  emptyButtonText: { fontFamily: fonts.strong, color: colors.onPrimary, fontSize: 16 },
});
