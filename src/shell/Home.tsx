import {BackupReminder} from './BackupReminder';
import {AndroidHomeIdle} from './AndroidHomeIdle';
import type {WorkspaceViews} from './workspace-views';
import { OwnerContext } from './IdentityOwnerContext';
import {HomeUpdates, UpdateBadge, type HomeUpdateModel} from './HomeUpdates';
import {forInstalledPin, type DisplayUpdate} from './update-presentation';
import { HomePlayer } from './AudioControls';
import {OfflineSaveControls} from './OfflineSaveControls';
import {createHomeArtwork, type HomeArtwork, type IconPriority} from './home-artwork';
import type {PublishedLaunchIcon} from '../napplets/verified-launch-metadata';
import { useContext, useEffect, useState, useSyncExternalStore } from 'react';
import { Image } from 'expo-image';
import { AccessibilityInfo, AppState, ScrollView, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import Animated from 'react-native-reanimated';
import { useReducedMotion } from './useReducedMotion';
import { ShellPressable } from './ShellPressable';
import { pinnedNapplets, pinKey, type RemovedHomePin } from './pins';
import { recentlyClosed } from './recently-closed';
import type { NappletDescriptor, Workspace } from './workspace';
import { useShellStyles, type ShellPalette, type ShellFonts } from './theme';

function PinArtwork({icon, priority, title}: {icon: PublishedLaunchIcon; priority: IconPriority; title: string}) {
  const {styles} = useShellStyles(createStyles);
  const media = useContext(OwnerContext)?.launchReviewMedia;
  const [uri, setUri] = useState(() => media?.cachedIconUri?.(icon));
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!media || uri || priority === 'resident' || priority === 'hidden') return;
    const controller = new AbortController();
    void media.readIcon(icon, controller.signal, priority).then(value => {
      if (!controller.signal.aborted) setUri(value);
    }).catch(() => undefined);
    return () => controller.abort();
  }, [icon, media, priority, uri]);
  return uri && !failed
    ? <Image source={{uri}} style={styles.artwork} contentFit="cover" cachePolicy="none" allowDownscaling
        enforceEarlyResizing autoplay={false} recyclingKey={icon.hash} onError={() => setFailed(true)} />
    : <Monogram title={title} />;
}

function Monogram({title, small}: {title: string; small?: boolean}) {
  const {styles} = useShellStyles(createStyles);
  return <Text style={[styles.monogram, small && styles.smallMonogram]}>{Array.from(title.trim()).slice(0, 2).join('').toUpperCase()}</Text>;
}

function PinIcon({pin, priority}: {pin: NappletDescriptor; priority: IconPriority}) {
  const {styles} = useShellStyles(createStyles);
  return <View style={styles.icon} accessible={false}>{pin.appId === 'napplet-discovery' && pin.source === 'bundled'
    ? <Image cachePolicy="none" source={require('../../assets/shell/discover.png')} style={styles.artwork} contentFit="cover" />
    : pin.icon && priority !== 'hidden'
      ? <PinArtwork key={pin.icon.hash} icon={pin.icon} priority={priority} title={pin.title} />
      : <Monogram title={pin.title} />}</View>;
}

const noSubscription = () => () => undefined;
function useHomeArtwork() {
  const [grid] = useState(createHomeArtwork);
  const transition = useContext(OwnerContext)?.transition;
  const phase = useSyncExternalStore(transition?.subscribe ?? noSubscription,
    () => transition?.getSnapshot().phase);
  const [active, setActive] = useState(AppState.currentState === 'active');
  useEffect(() => {
    const app = AppState.addEventListener('change', state => setActive(state === 'active'));
    return () => { app.remove(); grid.dispose(); };
  }, [grid]);
  return {grid, ready: active && phase === 'ready', active: active && (phase === 'ready' || phase === 'confirming')};
}

const wobble = {
  from: {transform: [{rotate: '-2.5deg'}]},
  to: {transform: [{rotate: '2.5deg'}]},
};
const unpinActions = [{name: 'unpin', label: 'Unpin from Home'}];

interface ShortcutProps {
  available: DisplayUpdate | undefined; review(entry: DisplayUpdate): void;
  grid: HomeArtwork; active: boolean; initial: boolean;
  pin: NappletDescriptor; editing: boolean; reverse: boolean; animate: boolean; large: boolean; disabled: boolean;
  onOpen(): void; onEdit(): void; onUnpin(): void;
}

function Shortcut({available, review, grid, active, initial, pin, editing, reverse, animate, large, disabled, onOpen, onEdit, onUnpin}: ShortcutProps) {
  const {styles} = useShellStyles(createStyles, true);
  const key = pinKey(pin);
  const priority = useSyncExternalStore(grid.subscribe, () => grid.priority(key, initial));
  useEffect(() => () => grid.remove(key), [grid,key]);
  const icon = <Animated.View pointerEvents="none" style={animate && {animationName: wobble, animationDuration: 145,
    animationIterationCount: 'infinite', animationTimingFunction: 'ease-in-out', animationDirection: reverse ? 'alternate-reverse' : 'alternate'}}>
    <PinIcon key={pin.version} pin={pin} priority={active ? priority : 'hidden'} />
  </Animated.View>;
  // Keep the long-press responder mounted until the finger lifts in edit mode.
  return <View style={[styles.cell, large && styles.largeCell]} onLayout={({nativeEvent}) => grid.measure(key, nativeEvent.layout.y + 12)}>
    <ShellPressable accessible={!editing} accessibilityElementsHidden={editing}
      importantForAccessibility={editing ? 'no-hide-descendants' : 'auto'} accessibilityRole="button" accessibilityLabel={`Open ${pin.title}`}
      accessibilityHint="Touch and hold to edit Home." accessibilityActions={unpinActions}
      onAccessibilityAction={({nativeEvent}) => { if (!disabled && nativeEvent.actionName === 'unpin') onUnpin(); }}
      testID={editing ? undefined : `home-pin-${pin.id}`} disabled={disabled}
      onPress={() => { if (!editing) onOpen(); }} onLongPress={onEdit} style={styles.shortcut}>
      {icon}<Text style={styles.label}>{pin.title}</Text>
    </ShellPressable>
    {!editing && available && <UpdateBadge entry={available} disabled={disabled} review={review} />}
    {editing && <ShellPressable accessibilityRole="button" accessibilityLabel={`Unpin ${pin.title}`} testID={`home-unpin-${pin.id}`}
      disabled={disabled} onPress={onUnpin} style={styles.minusTarget}>
      <View pointerEvents="none" style={styles.minus}><View style={styles.minusLine} /></View>
    </ShellPressable>}
  </View>;
}

function GridMark() {
  const {styles} = useShellStyles(createStyles, true);
  return <View accessible={false} style={styles.gridMark}>
    {[0, 1, 2, 3].map(square => <View key={square} style={styles.gridSquare} />)}
  </View>;
}

/** Artwork comes from memory only, so this list never contacts a media server. */
function ClosedRow({item, disabled, onOpen}: {item: NappletDescriptor; disabled: boolean; onOpen(): void}) {
  const {styles} = useShellStyles(createStyles, true);
  const media = useContext(OwnerContext)?.launchReviewMedia;
  const uri = item.icon && media?.cachedIconUri?.(item.icon);
  return <ShellPressable accessibilityRole="button" accessibilityLabel={`Open ${item.title}`} disabled={disabled}
    testID={`home-closed-${item.id}`} onPress={onOpen} style={styles.closedRow}>
    <View style={[styles.icon, styles.smallIcon]} accessible={false}>{uri
      ? <Image source={{uri}} style={styles.artwork} contentFit="cover" cachePolicy="none" allowDownscaling autoplay={false} />
      : <Monogram title={item.title} small />}</View>
    <Text style={styles.closedTitle}>{item.title}</Text>
  </ShellPressable>;
}

function RecentlyClosed({items, disabled, onOpen, onClear}: {
  items: readonly NappletDescriptor[]; disabled: boolean; onOpen(item: NappletDescriptor): void; onClear(): void;
}) {
  const {styles} = useShellStyles(createStyles, true);
  if (items.length === 0) return null;
  return <View style={styles.closed} testID="home-recently-closed">
    <View style={styles.closedHeader}>
      <Text accessibilityRole="header" style={styles.closedHeading}>Recently closed</Text>
      <ShellPressable accessibilityRole="button" accessibilityLabel="Clear recently closed"
        accessibilityHint="Clears this list only. Napplet data stays." disabled={disabled} onPress={onClear} style={styles.undo}>
        <Text style={styles.accent}>Clear</Text>
      </ShellPressable>
    </View>
    {items.map(item => <ClosedRow key={item.id} item={item} disabled={disabled} onOpen={() => onOpen(item)} />)}
  </View>;
}

function EmptyHome({disabled, onDiscover}: {disabled: boolean; onDiscover(): void}) {
  const {styles} = useShellStyles(createStyles);
  return <View style={styles.empty}>
    <Text style={styles.detail}>Pin a napplet from its menu to keep it on Home.</Text>
    <ShellPressable accessibilityRole="button" disabled={disabled} onPress={onDiscover} style={styles.emptyAction}>
      <Text style={styles.accent}>Discover napplets</Text>
    </ShellPressable>
  </View>;
}

function UnpinnedNotice({title, disabled, onUndo}: {title: string; disabled: boolean; onUndo(): void}) {
  const {styles} = useShellStyles(createStyles);
  return <View style={styles.notice}>
    <Text style={styles.noticeText}>{title} unpinned</Text>
    <ShellPressable accessibilityRole="button" disabled={disabled} testID="home-undo" onPress={onUndo} style={styles.undo}>
      <Text style={styles.accent}>Undo</Text>
    </ShellPressable>
  </View>;
}

function useHomeEditing(onUnpin: (pin: NappletDescriptor) => RemovedHomePin | undefined, onUndo: (removed: RemovedHomePin) => boolean) {
  const [editing, setEditing] = useState(false);
  const [removed, setRemoved] = useState<RemovedHomePin>();
  function remove(pin: NappletDescriptor) {
    const entry = onUnpin(pin);
    if (!entry) return;
    setEditing(true);
    setRemoved(entry);
    AccessibilityInfo.announceForAccessibility(`${entry.pin.title} unpinned. Undo available.`);
  }
  function undo() {
    if (removed && onUndo(removed)) {
      setRemoved(undefined);
      AccessibilityInfo.announceForAccessibility(`${removed.pin.title} restored to Home.`);
    }
  }
  function finish() {
    setEditing(false);
    setRemoved(undefined);
  }
  return {editing, removed, edit: () => setEditing(true), remove, undo, finish};
}

export function Home({updates, idleViews, workspace, disabled, onOpen, onUnpin, onUndo, onOverview, onDiscover, onAudioOpen, onBackup, onClearClosed}: {
  idleViews?: WorkspaceViews;
  onAudioOpen(id: string): void;
  updates: HomeUpdateModel; workspace: Workspace; disabled: boolean; onOpen(pin: NappletDescriptor): void;
  onUnpin(pin: NappletDescriptor): RemovedHomePin | undefined; onUndo(removed: RemovedHomePin): boolean;
  onOverview(): void; onDiscover(): void; onBackup(): void; onClearClosed(): void;
}) {
  const {styles} = useShellStyles(createStyles);
  const [page, navigate] = useState<'list' | DisplayUpdate>();
  const {editing, removed, edit, remove, undo, finish} = useHomeEditing(onUnpin, onUndo);
  const {fontScale, height} = useWindowDimensions();
  // Before native layout, only mount resident artwork that could fit on screen.
  const initialCells = Math.ceil(height / 85) * (fontScale > 1.35 ? 2 : 3);
  const reduced = useReducedMotion();
  const pins = pinnedNapplets(workspace);
  const {grid, active, ready} = useHomeArtwork();

  if (page && disabled) navigate(undefined);
  return <View style={styles.home} testID="shell-home">
    <ScrollView keyboardShouldPersistTaps="handled" style={styles.scroll} contentContainerStyle={styles.content}
      scrollEventThrottle={32} onLayout={({nativeEvent}) => grid.resize(nativeEvent.layout.height)}
      onScroll={({nativeEvent}) => grid.viewport(nativeEvent.contentOffset.y, nativeEvent.layoutMeasurement.height)}>
      <View style={styles.grid} onLayout={({nativeEvent}) => grid.grid(nativeEvent.layout.y)}>{pins.map((pin, index) => <Shortcut
        available={forInstalledPin(updates.entries, pin)} review={navigate} grid={grid} active={active} initial={index < initialCells} key={pinKey(pin)} pin={pin} large={fontScale > 1.35}
        editing={editing} reverse={index % 2 !== 0} animate={editing && !reduced && !disabled} disabled={disabled}
        onOpen={() => onOpen(pin)} onEdit={edit} onUnpin={() => remove(pin)} />)}</View>
      {!editing && <>
        {pins.length === 0 && <EmptyHome disabled={disabled} onDiscover={onDiscover} />}
        <RecentlyClosed items={recentlyClosed(workspace)} disabled={disabled} onOpen={onOpen} onClear={onClearClosed} />
      </>}
    </ScrollView>
    {!editing && <>
      <BackupReminder disabled={disabled} onBackup={onBackup} />
      <OfflineSaveControls disabled={disabled}>
        {idleViews && <AndroidHomeIdle views={idleViews} ready={ready} covered={Boolean(page || removed)} />}
      </OfflineSaveControls>
      <HomePlayer disabled={disabled} onOpen={onAudioOpen} />
    </>}
    {removed && <UnpinnedNotice title={removed.pin.title} disabled={disabled} onUndo={undo} />}
    {page && !disabled && <HomeUpdates page={page} model={updates} navigate={navigate} />}
    <HomeLinks editing={editing} disabled={disabled} stacked={fontScale > 1.35}
      hasUpdates={updates.entries.some(entry => entry.eventId)} onOverview={editing ? finish : onOverview}
      onUpdates={() => navigate('list')} />
  </View>;
}
function HomeLinks({editing, disabled, stacked, hasUpdates, onOverview, onUpdates}: {
  editing: boolean; disabled: boolean; stacked: boolean; hasUpdates: boolean;
  onOverview(): void; onUpdates(): void;
}) {
  const {styles} = useShellStyles(createStyles);
  return <View style={[styles.links, stacked && styles.stacked]}>
    <ShellPressable accessibilityRole="button" disabled={disabled} testID={editing ? 'home-done' : 'home-overview'}
      onPress={onOverview} style={styles.footer}>
      {!editing && <GridMark />}
      <Text style={styles.footerText}>{editing ? 'Done' : 'All napplets'}</Text>
    </ShellPressable>
    {!editing && <ShellPressable accessibilityRole="button" testID="home-updates" disabled={disabled}
      onPress={onUpdates} style={styles.footer}>
      <Text style={styles.footerText}>Updates</Text>
      {hasUpdates && <View style={styles.dot} />}
    </ShellPressable>}
    </View>;
}

const createStyles = (colors: ShellPalette, fonts: ShellFonts) => StyleSheet.create({
  home: {flex: 1, paddingBottom: 12},
  scroll: {flex: 1},
  content: {paddingHorizontal: 12, paddingTop: 14, paddingBottom: 16},
  grid: {flexDirection: 'row', flexWrap: 'wrap', rowGap: 4},
  cell: {width: '33.333%', alignItems: 'center', paddingHorizontal: 4}, largeCell: {width: '50%'},
  shortcut: {width: '100%', alignItems: 'center', paddingTop: 12, paddingBottom: 6, gap: 7},
  icon: {width: 60, height: 60, borderRadius: 15, backgroundColor: colors.raised, alignItems: 'center', justifyContent: 'center'},
  artwork: {width: '100%', height: '100%', borderRadius: 15},
  monogram: {fontFamily: fonts.strong, fontSize: 21, color: colors.text},
  smallIcon: {width: 40, height: 40, borderRadius: 10, overflow: 'hidden'},
  smallMonogram: {fontSize: 15},
  closed: {marginTop: 20, paddingHorizontal: 12},
  closedHeader: {flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between'},
  closedHeading: {flexShrink: 1, fontFamily: fonts.strong, fontSize: 16, color: colors.text},
  closedRow: {flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 6},
  closedTitle: {flex: 1, fontFamily: fonts.medium, fontSize: 16, color: colors.text},
  label: {fontFamily: fonts.medium, fontSize: 15, color: colors.text, textAlign: 'center'},
  minus: {width: 20, height: 20, borderRadius: 10,
    borderWidth: 1, borderColor: '#38322D', backgroundColor: '#F7F2E9', alignItems: 'center', justifyContent: 'center'},
  minusLine: {width: 9, height: 2, borderRadius: 1, backgroundColor: '#302C28'},
  minusTarget: {position: 'absolute', left: '50%', marginLeft: -46, top: 0, zIndex: 1, width: 48, height: 48, paddingTop: 7, paddingLeft: 11, borderRadius: 12},
  empty: {alignItems: 'center', alignSelf: 'center', padding: 14},
  detail: {fontFamily: fonts.body, color: colors.text, fontSize: 16, textAlign: 'center'},
  emptyAction: {justifyContent: 'center', paddingHorizontal: 12},
  notice: {flexDirection: 'row', alignItems: 'center', marginHorizontal: 24, paddingLeft: 16, paddingRight: 4,
    marginBottom: 8, backgroundColor: colors.surface, borderRadius: 13},
  noticeText: {flex: 1, fontFamily: fonts.medium, fontSize: 16, color: colors.text},
  undo: {justifyContent: 'center', paddingHorizontal: 12},
  accent: {fontFamily: fonts.strong, color: colors.accent, fontSize: 16},
  links:{flexDirection:'row',justifyContent:'center',alignItems:'center'},
  stacked:{flexDirection:'column'},
  dot:{width:8,height:8,borderRadius:4,backgroundColor:colors.accent},
  footer: {flexShrink:1,alignSelf: 'center', flexDirection: 'row', gap: 9, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 16},
  footerText: {fontFamily: fonts.strong, fontSize: 16, color: colors.text, flexShrink: 1},
  gridMark: {flexDirection: 'row', flexWrap: 'wrap', width: 12, height: 12, gap: 2},
  gridSquare: {width: 5, height: 5, borderRadius: 1, backgroundColor: colors.text},
});
