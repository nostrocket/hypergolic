import { intentCaller, returnFromIntent } from './intent-navigation';
import { useReducedMotion } from './useReducedMotion';
import type { WorkspaceViews } from './workspace-views';
import { useOverviewSwipe } from './useOverviewSwipe';
import { useWorkspaceViews } from './useWorkspaceViews';
import { Home } from './Home';
import { idleHomeViews } from './AndroidHomeIdle';
import { usePinUpdates } from './usePinUpdates';
import { ShellAudioContext } from './ShellAudioContext';
import { ShellAudio } from './shell-audio';
import { homeVisible, isPinned } from './pins';
import { useHomeNavigation } from './useHomeNavigation';
import { developerToolsEnabled } from '../config/build-info';
import { initialWorkspaceForBuild } from './initial-workspace';
import { isHostActivityBlocked } from './workspace-activity';
import { WorkspaceFullscreenContext, useWorkspaceFullscreen } from './WorkspaceFullscreen';
import { useWorkspaceDiscovery } from './useWorkspaceDiscovery';
import { DiscoveryAccessReview } from './DiscoveryAccessReview';
import { useFullscreenExit } from './useFullscreenExit';
import { FeedNotice } from './FeedNotice';
import { ReloadNotice } from './ReloadNotice';
import { LinkOpenNotice } from './LinkOpenNotice';
import { useWorkspaceNearby } from './WorkspaceNearby';
import { WorkspaceHeader } from './WorkspaceHeader';
import {useDiagnostics} from './useDiagnostics';
import { OverviewCardMenu, WorkspaceMenu } from './WorkspaceMenu';
import { useWorkspaceMenu } from './useWorkspaceMenu';
import { useWorkspaceConfig } from './useWorkspaceConfig';
import { OwnerContext } from './IdentityOwnerContext';
import { useWorkspaceBack } from './useWorkspaceBack';
import { useBundledNapplets } from './useBundledNapplets';
import { publishedSettingsActions } from './published-settings-actions';
import { WorkspaceBackdrop } from './ShellBackdrop';
import { PublishedUpdateContext } from './PublishedUpdateContext';
import {snapshotEventId} from '../napplets/published-identity';
import {useCloseChecks} from './useCloseChecks';
import { useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ComponentType, type ReactNode, type RefObject } from 'react';
import { AccessibilityInfo, AppState, Keyboard, Platform, ScrollView, useWindowDimensions, StyleSheet, Text, View, type ViewInstance } from 'react-native';
import { ShellModal as Modal } from './ShellModal';
import { SettingsKeyboardViewport } from './SettingsKeyboardViewport';
import { ShellPressable as Pressable } from './ShellPressable';
import { cancelAnimation, Easing, useSharedValue, withTiming, type SharedValue } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import type { HostEvent } from '../runtime/NappletHost';
import { ClosePrompt } from './ClosePrompt';
import { type ShellIdentity } from './Header';
import type { OverviewHandle } from './Overview';
import { WorkspaceStage } from './WorkspaceStage';
import {useZoomReset} from './useZoomReset';
import { directionForHandle, type HandleSide } from './motion';
import { usesGameControls, setGameControls, adjacentNapplet, closeNapplet, focusNapplet, showOverview, type NappletDescriptor, type Workspace } from './workspace';
import { displayFontSize, useShellStyles, type ShellPalette, type ShellFonts } from './theme';
import { RuntimeContext } from '../runtime/RuntimeContext';
import { ReviewFocus } from './ReviewFocus';
import type { ConsentReview, ReviewAnswer } from '../napplets/saved-data-offer';
import type { PublishedUpdateProgress, PublishedUpdateReview } from '../napplets/published-session';

import { type BundledVariant } from './fixtures';

const noPending = new Set<string>();
export interface SettingsActions {
  identity?: ShellIdentity;
  closeSettings: () => void;
  /** Opens on the backup review, for the reminder on Home. */
  startWithBackup?: boolean;
  indexHeader: ReactNode;
  backHandler: RefObject<(() => void) | null>;
  openBundledTest: () => void;
  openStateLab: (variant: Exclude<BundledVariant, 'ux-lab'>) => void;
  openPublished: (link: string, signal: AbortSignal, review: ConsentReview, packagedEventId?: string, waiting?: (value:boolean)=>void) => Promise<void>;
  publishedSessions: readonly NappletDescriptor[];
  checkPublishedUpdate: (session: NappletDescriptor, signal: AbortSignal,
    reviewUpdate: (request: PublishedUpdateReview) => Promise<ReviewAnswer>,
    reviewConsent: ConsentReview, nearbyOnly?:boolean,
    source?: 'home' | 'discover', expectedEventId?: string, onProgress?: PublishedUpdateProgress) => Promise<boolean>;
}
export interface ShellProps {
  views?: WorkspaceViews;
  blocked?: boolean;
  /** Trusted review occlusion blocks input without changing the committed focused source. */
  hostActivityBlocked?: boolean;
  homeIdleBlocked?: boolean;
  initialWorkspace?: Workspace;
  workspace?: Workspace;
  getWorkspace?: () => Workspace;
  onWorkspaceChange?: (workspace: Workspace) => void;
  identity?: ShellIdentity;
  pendingApprovals?: ReadonlySet<string>;
  canCloseWithoutWarning?: (sessionId: string) => boolean;
  reviewBanner?: ReactNode;
  /** Tells the person that the workspace is not saved. Shown on every workspace screen, including full screen. */
  saveNotice?: ReactNode;
  footer?: ReactNode;
  onBeforeClose?: (session: NappletDescriptor) => void;
  onHostEvent?: (event: HostEvent) => void;
  settingsComponent?: ComponentType<SettingsActions>;
}

const noRoutingSubscription = () => () => undefined;
const noRoutingReview = () => null;

/** A routing review covers guest input while its originating session stays active. */
function useStageInputBlocked(shellBlocked: boolean): boolean {
  const reviews = useContext(OwnerContext)?.routing?.reviews;
  const current = useSyncExternalStore(reviews?.subscribe ?? noRoutingSubscription, reviews?.getSnapshot ?? noRoutingReview);
  return shellBlocked || current !== null;
}

function useSettingsScreen() {
  const [settings, setSettings] = useState(false);
  const [backupFirst, setBackupFirst] = useState(false);
  const showSettings = (backup: boolean) => { setBackupFirst(backup); setSettings(true); };
  return {settings, setSettings, backupFirst, showSettings};
}

function useWorkspaceAnimation() {
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const animation = useRef<{ value: SharedValue<number>; token: symbol } | null>(null);
  const reduced = useReducedMotion();
  const runAnimation = useCallback((value: SharedValue<number>, toValue: number, done: () => void, duration = 280) => {
    if (animation.current) cancelAnimation(animation.current.value);
    const token = Symbol('transition');
    animation.current = { value, token };
    busyRef.current = true;
    setBusy(true);
    const finish = (finished: boolean) => {
      if (animation.current?.token !== token) return;
      animation.current = null;
      busyRef.current = false;
      setBusy(false);
      if (finished) done();
    };
    value.set(withTiming(toValue, { duration: reduced ? 0 : duration, easing: Easing.out(Easing.cubic) }, finished => {
      scheduleOnRN(finish, finished === true);
    }));
  }, [reduced]);
  useEffect(() => () => {
    const running = animation.current;
    animation.current = null;
    if (running) cancelAnimation(running.value);
  }, []);
  return {busy, busyRef, runAnimation};
}

function useNavigationKeyboard(current: RefObject<Workspace>, blocked: boolean, hostActivityBlocked: boolean, settings: boolean) {
  const runtime = useContext(RuntimeContext);
  const keyboardVisible = useRef(false);
  useEffect(() => {
    const shown = Keyboard.addListener('keyboardDidShow', () => { keyboardVisible.current = true; });
    const hidden = Keyboard.addListener('keyboardDidHide', () => { keyboardVisible.current = false; });
    return () => { shown.remove(); hidden.remove(); };
  }, []);
  const dismissForNavigation = useCallback(() => {
    const state = current.current;
    if (Platform.OS === 'ios' && AppState.currentState === 'active' && !blocked && !hostActivityBlocked &&
        !settings && !state.home && !state.overview && state.focusedId) {
      runtime?.recordNavigationKeyboard?.(state.focusedId, Keyboard.isVisible());
    }
    Keyboard.dismiss();
  }, [blocked, current, hostActivityBlocked, runtime, settings]);
  return {keyboardVisible, dismissForNavigation};
}

function useWorkspacePosition(workspace: Workspace, busyRef: RefObject<boolean>, focusedIndex: number, fullscreen: boolean) {
  const progress = useSharedValue(workspace.overview ? 1 : 0);
  const position = useSharedValue(focusedIndex);
  const scrollY = useSharedValue(0);
  useEffect(() => {
    if (!busyRef.current) { position.set(focusedIndex); progress.set(workspace.overview ? 1 : 0); }
  }, [busyRef, focusedIndex, fullscreen, position, progress, workspace.overview]);
  return {progress, position, scrollY};
}

export function Shell({ views: managedViews, blocked = false, hostActivityBlocked = blocked, homeIdleBlocked, initialWorkspace, workspace: controlledWorkspace, getWorkspace, onWorkspaceChange, identity, pendingApprovals, canCloseWithoutWarning, onBeforeClose, onHostEvent, reviewBanner, saveNotice, footer, settingsComponent: SettingsContent }: ShellProps) {
  const { styles } = useShellStyles(createStyles);
  const runtime = useContext(RuntimeContext);
  const owner = useContext(OwnerContext);
  const [localWorkspace, setLocalWorkspace] = useState(() => initialWorkspace ?? initialWorkspaceForBuild());
  const workspace = controlledWorkspace ?? localWorkspace;
  const [audio] = useState(() => new ShellAudio());
  const {views, background, idleChecks} = useWorkspaceViews(workspace, managedViews, {runtime, audio, pendingApprovals, canCloseWithoutWarning});
  const fullscreen = useWorkspaceFullscreen(workspace);
  const current = useRef(workspace);
  useLayoutEffect(() => { current.current = workspace; }, [workspace]);
  const change = useCallback((next: Workspace) => {
    current.current = next;
    if (controlledWorkspace === undefined) setLocalWorkspace(next);
    onWorkspaceChange?.(next);
  }, [onWorkspaceChange, controlledWorkspace]);
  const {settings, setSettings, backupFirst, showSettings} = useSettingsScreen();
  const [closingId, setClosingId] = useState<string | null>(null);
  const [handleDragging, setHandleDragging] = useState(false);
  const {busy, busyRef, runAnimation} = useWorkspaceAnimation();
  const lastCloseId = useRef<string | null>(null);
  const overview = useRef<OverviewHandle>(null);
  const identityKey = identity?.npub;
  const updates = usePinUpdates(runtime, workspace, identityKey, !blocked);
  const {closeChecks, closeCheck, receiveHostEvent, requestClose: checkClose} = useCloseChecks({
    workspace: current, blocked, identity: identityKey, lifetime: runtime,
    pendingApprovals, canCloseWithoutWarning, onClean: closeSession, onWarning: setClosingId, onHostEvent, background,
  });
  const focusedIndex = Math.max(0, workspace.sessions.findIndex(session => session.id === workspace.focusedId));
  const focused = workspace.sessions.find(session => session.id === workspace.focusedId);
  const { session: menuSession, cardSession, openCard, visible: menuVisible, anchor: menuAnchor, dismiss: dismissMenu, open: openMenu, clear: clearMenu } =
    useWorkspaceMenu(workspace, overview, { blocked, fullscreen, busy: busyRef, dragging: handleDragging, closeChecks });
  const navigationBlocked = [blocked, busy, closeCheck].some(Boolean);
  const {progress, position, scrollY} = useWorkspacePosition(workspace, busyRef, focusedIndex, fullscreen);
  const {keyboardVisible, dismissForNavigation} = useNavigationKeyboard(current, blocked, hostActivityBlocked, settings);
  const focusSession = useCallback((id: string) => {
    if (blocked || busyRef.current || closeChecks.isPending()) return;
    const state = current.current;
    const index = state.sessions.findIndex(session => session.id === id);
    if (index < 0) return;
    dismissForNavigation();
    position.set(index);
    change(focusNapplet(state, id));
    runAnimation(progress, 0, () => AccessibilityInfo.announceForAccessibility(state.sessions[index].title));
  }, [busyRef, blocked, change, closeChecks, dismissForNavigation, position, progress, runAnimation]);
  const openOverview = useCallback(() => {
    if (blocked || busyRef.current || closeChecks.isPending()) return;
    dismissForNavigation();
    overview.current?.revealCard(current.current.focusedId);
    change(showOverview(current.current));
    runAnimation(progress, 1, () => overview.current?.focusCard(current.current.focusedId));
  }, [busyRef, blocked, change, closeChecks, dismissForNavigation, progress, runAnimation]);
  const {clearClosed, openHome, openPin, togglePin, unpin, undoUnpin} = useHomeNavigation({dismissForNavigation, blocked: navigationBlocked, busyRef, closeChecks, current,
    clearMenu, change, progress, focusSession, discover: () => openDiscovery()});
  const returnToCaller = useCallback(() => {
    const state = current.current;
    const next = returnFromIntent(state);
    if (next === state || blocked || busyRef.current || closeChecks.isPending()) return false;
    dismissForNavigation();
    change(next);
    AccessibilityInfo.announceForAccessibility(intentCaller(state)!.title);
    return true;
  }, [blocked, busyRef, change, closeChecks, dismissForNavigation]);
  const onHandleEnd = (side: HandleSide, result: 'overview' | 'switch' | 'cancel') => handleWorkspaceGestureEnd({
    side, result, blocked, fullscreen, busyRef, focusedIndex, current, position, openOverview, runAnimation, change,
    setHandleDragging,
  });
  function closeSession(id: string) {
    closeChecks.forget(id);
    confirmWorkspaceNappletClose({closingId: id, current, onBeforeClose, runtime, change, setClosingId, lastCloseId, overview});
  }
  const requestClose = (id: string) => {
    if (blocked || busyRef.current || closeChecks.isPending()) return;
    dismissForNavigation();
    lastCloseId.current = id;
    void checkClose(id);
  };
  const keepOpen = () => {
    setClosingId(null);
    // Modal's Android onDismiss is not guaranteed; focus follows the next commit too.
    requestAnimationFrame(() => overview.current?.focusCard(lastCloseId.current));
  };
  const confirmClose = () => { if (closingId) closeSession(closingId); };
  const openSettings = (start?: 'backup') => { if (!blocked && !busyRef.current && !closeChecks.isPending()) { dismissForNavigation(); showSettings(start === 'backup'); } };
  const openFixture = useBundledNapplets({ current, runtime, position, progress, change, setSettings });
  const openBundledTest = () => openFixture('ux-lab');
  const publishedActions = () => publishedSettingsActions({
    runtime, blocked, getWorkspace: getWorkspace ?? (() => current.current), position, progress, change, setSettings, onBeforeClose,
  });
  const openPublished: SettingsActions['openPublished'] = (...args) => publishedActions().openPublished(...args);
  const checkPublishedUpdate: SettingsActions['checkPublishedUpdate'] = (...args) => publishedActions().checkPublishedUpdate(...args);
  const discovery = useWorkspaceDiscovery({runtime, workspace, getWorkspace, current, blocked, busy, dragging: handleDragging,
    settings, menu: menuVisible, closing: closingId !== null, beforeClose: onBeforeClose,
    canNavigate: () => !blocked && !busyRef.current && !closeChecks.isPending(),
    position, progress, change, setSettings, openSettings,
  });
  const openDiscovery = discovery.open;
  const openNappletSettings = useWorkspaceConfig(owner, workspace, menuSession, clearMenu, {
    blocked: navigationBlocked, dragging: handleDragging, settings, closing: closingId !== null, discovery: discovery.review !== null,
  });
  const {panel, inspect} = useDiagnostics(workspace, navigationBlocked, identityKey, clearMenu);
  const panelOpen = [panel, settings, menuVisible, closingId, discovery.review].some(Boolean);
  const nearby = useWorkspaceNearby(workspace, focused, panelOpen, navigationBlocked, handleDragging, dismissForNavigation);
  const {obscured} = nearby;
  const inputBlocked = useStageInputBlocked(blocked || closeCheck !== null || obscured);
  const stageBlocked = busy || inputBlocked;
  const idleViews = idleHomeViews(views, pendingApprovals, stageBlocked, hostActivityBlocked,
    homeIdleBlocked, handleDragging, fullscreen, updates.busy);
  const {swipeId, swipeY, onDragEnd} = useOverviewSwipe(workspace, inputBlocked, scrollY, runAnimation, closeSession);
  useWorkspaceBack({ workspace, blocked: inputBlocked, fullscreen, menuVisible, busy: busyRef, keyboard: keyboardVisible,
    closeChecks, dismissMenu, openOverview, openHome, focusSession, returnToCaller });
  const fullscreenExit = useFullscreenExit({focusedId: workspace.focusedId, fullscreen, blocked: stageBlocked || nearby.reserved, dragging: handleDragging});
  const {resetZoom, registerZoomTarget, zoomResetAvailable} = useZoomReset({workspace, identity: identityKey, lifetime: runtime,
    active: AppState.currentState === 'active', blocked: navigationBlocked, dragging: handleDragging, settings,
    closing: closingId !== null, reviewing: discovery.review !== null}, clearMenu);
  return (
    <SafeAreaView {...fullscreenExit.handlers} style={styles.screen} edges={['top', 'right', 'bottom', 'left']}>
      <WorkspaceBackdrop home={homeVisible(workspace)} overview={workspace.overview} />
      <ReviewFocus sessionId={workspace.focusedId} overview={workspace.overview} busy={busy} dragging={handleDragging} blocked={blocked} settings={obscured} closing={closingId !== null} />
      <ShellAudioContext value={audio}>
      <View accessibilityElementsHidden={obscured} importantForAccessibility={obscured ? 'no-hide-descendants' : 'auto'} style={styles.content}>
        <WorkspaceHeader nearby={nearby.action} signing={nearby.strip} caller={intentCaller(workspace)?.title} onReturn={returnToCaller} exitPlacement={fullscreenExit.placement} home={homeVisible(workspace)} fullscreen={fullscreen} overview={workspace.overview} focused={focused} identity={identity} disabled={navigationBlocked || handleDragging}
          menuAnchor={menuAnchor} onSettings={openSettings} onHome={openHome} onOverview={openOverview} onMenu={openMenu} onAudioOpen={focusSession} />
        {saveNotice}
        {!obscured && reviewBanner}
        <LinkOpenNotice workspace={workspace} hidden={inputBlocked} />
        <FeedNotice workspace={workspace} hidden={stageBlocked} />
        <ReloadNotice workspace={workspace} views={views} hidden={inputBlocked} />
        <PublishedUpdateContext value={checkPublishedUpdate}>
        <WorkspaceStage views={views} idleChecks={idleChecks} home={<Home idleViews={idleViews} updates={updates} key={identityKey} workspace={workspace} disabled={stageBlocked} onOpen={openPin} onClearClosed={clearClosed} onAudioOpen={focusSession}
          onUnpin={unpin} onUndo={undoUnpin} onOverview={openOverview} onDiscover={openDiscovery} onBackup={() => openSettings('backup')} />} fullscreen={fullscreen} onZoomTarget={registerZoomTarget} closeCheck={closeCheck} workspace={workspace} progress={progress} position={position} scrollY={scrollY} swipeY={swipeY} swipeId={swipeId} busy={busy} blocked={stageBlocked} hostActivityBlocked={isHostActivityBlocked(hostActivityBlocked, obscured)} interactive={!handleDragging}
          pending={pendingApprovals ?? noPending} ref={overview} onHostEvent={receiveHostEvent} onFocus={focusSession} onClose={requestClose} onActions={openCard} onDiagnostics={inspect} onHome={openHome}
          onDragEnd={onDragEnd}
          onHandleStart={() => { setHandleDragging(true); dismissForNavigation(); cancelAnimation(position); }}
          onHandleEnd={onHandleEnd} />
        </PublishedUpdateContext>
      </View>
      </ShellAudioContext>
      <WorkspaceFullscreenContext value={fullscreen}>{footer}</WorkspaceFullscreenContext>
      <DiscoveryAccessReview review={discovery.review} decide={discovery.decide} />
      {panel}
      {nearby.sheet}
      {cardSession && <OverviewCardMenu session={cardSession} onDismiss={dismissMenu}
        onOpen={() => { clearMenu(); focusSession(cardSession.id); }} onDiagnostics={() => inspect(cardSession.id)}
        onClose={() => { clearMenu(); requestClose(cardSession.id); }} />}
      {menuSession && <WorkspaceMenu session={menuSession} gameControls={usesGameControls(workspace, menuSession)}
        onGameControls={enabled => change(setGameControls(current.current, menuSession, enabled))} pinned={isPinned(workspace, menuSession)} onPin={() => togglePin(menuSession)} disabled={navigationBlocked} onNappletSettings={openNappletSettings}
        onDiagnostics={() => inspect(menuSession.id)} onResetZoom={() => resetZoom(menuSession)} zoomResetDisabled={!zoomResetAvailable}
        onDismiss={dismissMenu} onOverview={() => { clearMenu(); openOverview(); }}
        onSettings={() => { clearMenu(); openSettings(); }} onClose={() => { clearMenu(); requestClose(menuSession.id); }} />}
      <ClosePrompt title={workspace.sessions.find(session => session.id === closingId)?.title ?? null} onKeepOpen={keepOpen} onClose={confirmClose} onDismiss={() => overview.current?.focusCard(lastCloseId.current)} />
      <ShellSettings settings={settings} startWithBackup={backupFirst} blocked={blocked} identity={identity} SettingsContent={SettingsContent}
        publishedSessions={workspace.sessions.filter(session => session.source === 'published' && !snapshotEventId(session.appId))}
        openSettings={() => setSettings(false)} openBundledTest={openBundledTest} openFixture={openFixture}
        openPublished={openPublished} checkPublishedUpdate={checkPublishedUpdate} />
    </SafeAreaView>
  );
}

interface ShellSettingsProps {
  startWithBackup: boolean;
  settings: boolean;
  blocked: boolean;
  identity?: ShellIdentity;
  SettingsContent?: ComponentType<SettingsActions>;
  publishedSessions: readonly NappletDescriptor[];
  openSettings: () => void;
  openBundledTest: () => void;
  openFixture: (variant: BundledVariant) => void;
  openPublished: SettingsActions['openPublished'];
  checkPublishedUpdate: SettingsActions['checkPublishedUpdate'];
}

function handleWorkspaceGestureEnd({ side, result, blocked, fullscreen, busyRef, focusedIndex, current, position, openOverview, runAnimation, change, setHandleDragging }: {
  side: HandleSide;
  result: 'overview' | 'switch' | 'cancel';
  blocked: boolean;
  fullscreen: boolean;
  busyRef: { current: boolean };
  focusedIndex: number;
  current: { current: Workspace };
  position: SharedValue<number>;
  openOverview: () => void;
  runAnimation: (value: SharedValue<number>, toValue: number, done: () => void, duration?: number) => void;
  change: (next: Workspace) => void;
  setHandleDragging: (dragging: boolean) => void;
}) {
  setHandleDragging(false);
  if (busyRef.current) return;
  if (fullscreen) { position.set(focusedIndex); return; }
  if (blocked) return;
  if (result === 'overview') { position.set(focusedIndex); openOverview(); return; }
  const id = result === 'switch' ? adjacentNapplet(current.current, directionForHandle(side)) : null;
  const destination = id ? current.current.sessions.findIndex(session => session.id === id) : focusedIndex;
  runAnimation(position, destination, () => {
    if (id) { change(focusNapplet(current.current, id)); AccessibilityInfo.announceForAccessibility(current.current.sessions[destination].title); }
  }, 190);
}

function confirmWorkspaceNappletClose({ closingId, current, onBeforeClose, runtime, change, setClosingId, lastCloseId, overview }: {
  closingId: string | null;
  current: { current: Workspace };
  onBeforeClose?: ShellProps['onBeforeClose'];
  runtime: { discardPublished: (id: string) => void } | null;
  change: (next: Workspace) => void;
  setClosingId: (id: string | null) => void;
  lastCloseId: { current: string | null };
  overview: { current: OverviewHandle | null };
}) {
  const session = current.current.sessions.find(item => item.id === closingId);
  if (!session) return;
  onBeforeClose?.(session);
  if (session.source === 'published') runtime?.discardPublished(session.id);
  change(closeNapplet(current.current, session.id));
  setClosingId(null);
  lastCloseId.current = null;
  requestAnimationFrame(() => overview.current?.focusCard(null));
}

function ShellSettings({ settings, startWithBackup, blocked, identity, SettingsContent, publishedSessions, openSettings, openBundledTest, openFixture, openPublished, checkPublishedUpdate }: ShellSettingsProps) {
  const { styles } = useShellStyles(createStyles);
  const {fontScale} = useWindowDimensions();
  const settingsClose = useRef<ViewInstance>(null);
  const backHandler = useRef<(() => void) | null>(null);
  const back = () => {
    if (!blocked) (backHandler.current ?? openSettings)();
  };
  const indexHeader = <View style={styles.settingsHeader}>
    <Text accessibilityRole="header" style={[styles.settingsTitle, {fontSize: displayFontSize(28, fontScale)}]}>Settings</Text>
    <Pressable ref={settingsClose} disabled={blocked} accessibilityRole="button" testID="settings-done"
      onPress={openSettings} style={styles.done}><Text style={styles.doneText}>Done</Text></Pressable>
  </View>;
  return (
    <Modal visible={settings} animationType="none" onRequestClose={back} onShow={() => {
      if (settingsClose.current) AccessibilityInfo.sendAccessibilityEvent(settingsClose.current, 'focus');
    }}>
      <SafeAreaProvider><SafeAreaView style={styles.settingsScreen} onAccessibilityEscape={back}>
        <SettingsKeyboardViewport>
        {settings && (SettingsContent ? <SettingsContent identity={identity} startWithBackup={startWithBackup} closeSettings={openSettings} indexHeader={indexHeader} backHandler={backHandler}
          openBundledTest={openBundledTest} openStateLab={openFixture} openPublished={openPublished}
          publishedSessions={publishedSessions} checkPublishedUpdate={checkPublishedUpdate} /> : <>{indexHeader}<ScrollView contentContainerStyle={styles.settingsBody}>
          <Text selectable testID="settings-full-npub" style={styles.settingsText}>{identity ? identity.npub : 'Identity is not configured in this build.'}</Text>
          {developerToolsEnabled && <><Text accessibilityRole="header" style={styles.settingsSection}>Bundled test napplets</Text>
          <Pressable testID="settings-open-ux-lab" accessibilityRole="button" onPress={openBundledTest} style={styles.openTest}><Text style={styles.openTestText}>Open UX Lab</Text><Text style={styles.addMark} accessible={false}>+</Text></Pressable></>}
        </ScrollView></>)}
        </SettingsKeyboardViewport>
      </SafeAreaView></SafeAreaProvider>
    </Modal>
  );
}

const createStyles = (colors: ShellPalette, fonts: ShellFonts) => StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.background },
  content: { flex: 1 },
  settingsScreen: { flex: 1, backgroundColor: colors.background },
  settingsHeader: { minHeight: 60, flexWrap: 'wrap', paddingHorizontal: 24, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  settingsTitle: { fontFamily: fonts.strong, fontSize: 28, color: colors.text },
  done: { minWidth: 48, minHeight: 48, alignItems: 'center', justifyContent: 'center' },
  doneText: { fontFamily: fonts.strong, fontSize: 16, color: colors.accent },
  settingsBody: { padding: 24, gap: 24 },
  settingsText: { fontFamily: fonts.body, color: colors.muted, fontSize: 15, lineHeight: 23 },
  settingsSection: { fontFamily: fonts.strong, color: colors.text, fontSize: 17, marginTop: 16 },
  openTest: { padding: 18, minHeight: 60, borderRadius: 16, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.subtle, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  openTestText: { fontFamily: fonts.body, color: colors.text, fontSize: 16 },
  addMark: { fontFamily: fonts.body, color: colors.accent, fontSize: 26 },
});
