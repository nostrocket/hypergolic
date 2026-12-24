import { homeVisible } from './pins';
import type { WorkspaceViews } from './workspace-views';
import { isFullWidthPortrait, MAX_LOADED_VIEWS, workspaceSessionActivity } from './workspace-activity';
import type { CloseCheckRequest } from './close-check';
import { forwardRef, memo, useCallback, useMemo, useState, useSyncExternalStore, type ReactNode } from 'react';
import { StyleSheet, Text, View, useWindowDimensions, type NativeSyntheticEvent } from 'react-native';
import Animated, { useAnimatedStyle, type SharedValue } from 'react-native-reanimated';
import { NappletHost, type HostEvent } from '../runtime/NappletHost';
import {useDisplayPreferences} from './DisplaySettings';
import { Handles } from './Handles';
import { Overview, type OverviewHandle } from './Overview';
import { cardTransform, clamp, OVERVIEW_RADIUS, overviewGeometry, resolveCardRect, type HandleSide, type CardMeasurement, type Rect, type Size } from './motion';
import { usesGameControls, adjacentNapplet, type NappletDescriptor, type Workspace } from './workspace';
import { useShellStyles, type ShellPalette, type ShellFonts, HANDLE_GUTTER } from './theme';
import { runtimeStatus } from './runtime-status';
import type {ZoomResetRegistration} from './zoom-reset';

const STARTING = 'Starting runtime';
function hideRuntimeStatus(status: string) {
  return !status || status === 'Runtime connected';
}

/** A card that is loaded again must not show how its last view ended. */
function useViewStatus(loaded: boolean) {
  const [status, setStatus] = useState(STARTING);
  if (!loaded && status !== STARTING) setStatus(STARTING);
  return [status, setStatus] as const;
}

interface LiveProps {
  loaded: boolean;
  hidden: boolean;
  covered: boolean;
  gameControls: boolean;
  gutter: number;
  session: NappletDescriptor;
  closeCheck: string;
  idleCheck?: string;
  index: number;
  size: Size;
  rect: Rect;
  progress: SharedValue<number>;
  position: SharedValue<number>;
  scrollY: SharedValue<number>;
  swipeY: SharedValue<number>;
  swipeId: SharedValue<string | null>;
  active: boolean;
  inputBlocked: boolean;
  raised: boolean;
  onZoomTarget: ZoomResetRegistration;
  onHostEvent?: (event: HostEvent) => void;
}
const LiveSession = memo(function LiveSession({ loaded, hidden, covered, gameControls, gutter, session, closeCheck, idleCheck, index, size, rect, progress, position, scrollY, swipeY, swipeId, active, inputBlocked, raised, onZoomTarget, onHostEvent }: LiveProps) {
  const { styles } = useShellStyles(createStyles);
  const [status, setStatus] = useViewStatus(loaded);
  const target = cardTransform(size, rect);
  const sessionId = session.id;
  const { x, y, scale } = target;
  const { width, height } = size;
  const movement = useAnimatedStyle(() => {
    const overview = progress.get();
    const liveScale = 1 + overview * (scale - 1);
    // The viewport is scaled after clipping. Keep the visible thumbnail radius in screen points.
    return { borderRadius: overview * OVERVIEW_RADIUS / liveScale, transform: [
      { translateX: (1 - overview) * (index - position.get()) * width + overview * x },
      { translateY: overview * (y - scrollY.get() + (swipeId.get() === sessionId ? swipeY.get() : 0)) },
      { scale: liveScale },
    ] };
  });
  const onNativeEvent = useCallback(({ nativeEvent }: NativeSyntheticEvent<HostEvent>) => {
    if (nativeEvent.sessionId !== session.id) return;
    if (nativeEvent.type !== 'close-check') setStatus(runtimeStatus(nativeEvent));
    onHostEvent?.(nativeEvent);
  }, [onHostEvent, session.id, setStatus]);
  return (
    <Animated.View collapsable={false} pointerEvents={active && !inputBlocked ? 'auto' : 'none'} importantForAccessibility={active && !inputBlocked ? 'auto' : 'no-hide-descendants'} accessibilityElementsHidden={!active || inputBlocked}
      style={[styles.live, { width, height, zIndex: raised ? 2 : 1, opacity: Number(!hidden) }, movement]}>
      {loaded ? <NappletHost covered={covered} gameControls={gameControls} onZoomTarget={onZoomTarget} closeCheck={closeCheck} idleCheck={idleCheck} active={active} inputBlocked={inputBlocked} session={session} onHostEvent={onNativeEvent} style={[styles.host, {marginHorizontal: gutter}]} />
        : <View style={styles.unloaded}><Text style={styles.reopen}>{raised
            ? `All ${MAX_LOADED_VIEWS} loaded napplets have unsaved work or are busy. Save your work, or close one in All napplets, to open this card.`
            : 'Open to load'}</Text></View>}
      <Text testID={`runtime-status-${session.id}`} importantForAccessibility={active ? 'auto' : 'no-hide-descendants'} accessibilityElementsHidden={!active} accessibilityLiveRegion={active ? 'polite' : 'none'} style={[styles.runtimeStatus, loaded && hideRuntimeStatus(status) && styles.connected]}>{loaded ? status : 'Not loaded'}</Text>
    </Animated.View>
  );
});

interface StageProps {
  views: WorkspaceViews;
  idleChecks: ReadonlyMap<string, string>;
  home?: ReactNode;
  fullscreen: boolean;
  onZoomTarget: ZoomResetRegistration;
  workspace: Workspace;
  closeCheck: CloseCheckRequest | null;
  progress: SharedValue<number>;
  position: SharedValue<number>;
  scrollY: SharedValue<number>;
  swipeY: SharedValue<number>;
  swipeId: SharedValue<string | null>;
  busy: boolean;
  blocked: boolean;
  hostActivityBlocked?: boolean;
  interactive: boolean;
  pending: ReadonlySet<string>;
  onHostEvent?: (event: HostEvent) => void;
  onFocus: (id: string) => void;
  onActions: (id: string) => void;
  onDiagnostics: (id: string) => void;
  onClose: (id: string) => void;
  onHome: () => void;
  onDragEnd: (id: string, cardBottom: number | null) => void;
  onHandleStart: () => void;
  onHandleEnd: (side: HandleSide, result: 'overview' | 'switch' | 'cancel') => void;
}

export const WorkspaceStage = forwardRef<OverviewHandle, StageProps>(function WorkspaceStage({ views, idleChecks, home, fullscreen, onZoomTarget, workspace, closeCheck, progress, position, scrollY, swipeY, swipeId, busy, blocked, hostActivityBlocked = blocked, interactive, pending, onHostEvent, onFocus, onActions, onDiagnostics, onClose, onHome, onDragEnd, onHandleStart, onHandleEnd }, ref) {
  const { styles } = useShellStyles(createStyles);
  const [size, setSize] = useState<Size>({ width: 0, height: 0 });
  const [measured, setMeasured] = useState<Record<string, CardMeasurement>>({});
  const window = useWindowDimensions();
  const {fontScale} = window;
  const {fullWidth} = useDisplayPreferences();
  const widePortrait = isFullWidthPortrait(workspace, window, fullWidth);
  const geometry = useMemo(() => overviewGeometry(size, workspace.sessions.length, fontScale), [fontScale, size, workspace.sessions.length]);
  const loadedViews = useSyncExternalStore(views.subscribe, views.getSnapshot);
  const disabled = busy || blocked;
  return <View style={[styles.stage, !fullscreen && styles.stageMargin, widePortrait && styles.fullWidth]} testID="shell-stage" onLayout={({ nativeEvent }) => {
    const { width, height } = nativeEvent.layout;
    // A transient zero-sized stage (IME/rotation) must not unmount live sessions.
    if (width <= 0 || height <= 0) return;
    setSize(previous => previous.width === width && previous.height === height ? previous : { width, height });
  }}>
    {size.width > 0 && size.height > 0 && <>
      {workspace.sessions.map((session, index) => <LiveSession covered={homeVisible(workspace) || (!workspace.overview && !busy && interactive && workspace.focusedId !== session.id)} loaded={loadedViews.has(session.id)} gameControls={usesGameControls(workspace, session)} hidden={homeVisible(workspace)} key={session.id} gutter={fullscreen || widePortrait ? 0 : HANDLE_GUTTER} onZoomTarget={onZoomTarget} session={session} idleCheck={idleChecks.get(session.id)} closeCheck={closeCheck?.sessionId === session.id ? JSON.stringify({id: closeCheck.id, generation: closeCheck.generation}) : ''} index={index} size={size} rect={resolveCardRect(geometry.cards[index], measured[session.id])}
        progress={progress} position={position} scrollY={scrollY} swipeY={swipeY} swipeId={swipeId} {...workspaceSessionActivity({focused: workspace.focusedId === session.id, overview: workspace.overview, busy, interactive, blocked, checkingClose: closeCheck !== null, hostActivityBlocked})}
        raised={workspace.focusedId === session.id} onHostEvent={onHostEvent} />)}
      {!homeVisible(workspace) && <Overview key={geometry.columns} ref={ref} loaded={loadedViews} sessions={workspace.sessions} geometry={geometry} size={size} visible={workspace.overview && !homeVisible(workspace)} busy={disabled} focusedId={workspace.focusedId}
        progress={progress} scrollY={scrollY} swipeId={swipeId} swipeY={swipeY} pending={pending} onFocus={onFocus} onClose={onClose} onActions={onActions} onDiagnostics={onDiagnostics} onHome={onHome}
        onDragEnd={onDragEnd}
        onMeasure={(id, measurement) => setMeasured(previous => {
          const prior = previous[id];
          return prior && resolveCardRect(measurement.expected, prior) === prior.actual
            && prior.actual.width === measurement.actual.width && prior.actual.height === measurement.actual.height
            ? previous : { ...previous, [id]: measurement };
        })} />}
      {homeVisible(workspace) && <View style={styles.home} pointerEvents={disabled ? 'none' : 'auto'}>{home}</View>}
      {!widePortrait && <Handles width={size.width} position={position} index={Math.max(0, workspace.sessions.findIndex(session => session.id === workspace.focusedId))} count={workspace.sessions.length} top={clamp(size.height * 0.62, 40, Math.max(40, size.height - 104))} disabled={fullscreen || workspace.overview || disabled}
        canPrevious={adjacentNapplet(workspace, -1) !== null} canNext={adjacentNapplet(workspace, 1) !== null}
        onStart={onHandleStart} onEnd={onHandleEnd} />}
    </>}
  </View>;
});
const createStyles = (colors: ShellPalette, fonts: ShellFonts) => StyleSheet.create({
  home: {...StyleSheet.absoluteFill, zIndex: 20},
  stage: { flex: 1, overflow: 'hidden' },
  fullWidth: { marginHorizontal: 0 },
  stageMargin: { marginHorizontal: 6, marginBottom: 2 },
  live: { position: 'absolute', left: 0, top: 0, overflow: 'hidden', backgroundColor: colors.background },
  host: { flex: 1 },
  unloaded: { flex: 1, justifyContent: 'center', alignItems: 'center' },
  reopen: { fontFamily: fonts.body, color: colors.muted, fontSize: 22 },
  connected: { position: 'absolute', height: 0, width: 0, paddingVertical: 0, opacity: 0 },
  runtimeStatus: { fontFamily: fonts.body, color: colors.muted, fontSize: 10, textAlign: 'center', paddingVertical: 5, backgroundColor: colors.background },
});
