import { OwnerContext } from './IdentityOwnerContext';
import { HomePlayer } from './AudioControls';
import {OfflineSaveControls} from './OfflineSaveControls';
import { useContext, useEffect, useState } from 'react';
import { Image } from 'expo-image';
import { AccessibilityInfo, ScrollView, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import Animated from 'react-native-reanimated';
import { useReducedMotion } from './useReducedMotion';
import { ShellPressable } from './ShellPressable';
import { pinnedNapplets, pinKey, type RemovedHomePin } from './pins';
import type { NappletDescriptor, Workspace } from './workspace';
import { useShellStyles, type ShellPalette, type ShellFonts } from './theme';

function PinIcon({pin}: {pin: NappletDescriptor}) {
  const {styles} = useShellStyles(createStyles);
  const owner = useContext(OwnerContext);
  const [uri, setUri] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const media = owner?.launchReviewMedia;
  useEffect(() => {
    if (!pin.icon || !media) return;
    const controller = new AbortController();
    void media.readIcon(pin.icon, controller.signal).then(value => {
      if (!controller.signal.aborted) setUri(value);
    }).catch(() => undefined);
    return () => controller.abort();
  }, [pin.icon, media]);
  return <View style={styles.icon} accessible={false}>{pin.appId === 'napplet-discovery' && pin.source === 'bundled'
    ? <Image cachePolicy="none" source={require('../../assets/shell/discover.png')} style={styles.artwork} contentFit="cover" />
    : uri && !failed ? <Image source={{uri}} style={styles.artwork} contentFit="cover" cachePolicy="none" autoplay={false} onError={() => setFailed(true)} />
      : <Text style={styles.monogram}>{Array.from(pin.title.trim()).slice(0, 2).join('').toUpperCase()}</Text>}</View>;
}

const wobble = {
  from: {transform: [{rotate: '-2.5deg'}]},
  to: {transform: [{rotate: '2.5deg'}]},
};
const unpinActions = [{name: 'unpin', label: 'Unpin from Home'}];

interface ShortcutProps {
  pin: NappletDescriptor; editing: boolean; reverse: boolean; animate: boolean; large: boolean; disabled: boolean;
  onOpen(): void; onEdit(): void; onUnpin(): void;
}

function Shortcut({pin, editing, reverse, animate, large, disabled, onOpen, onEdit, onUnpin}: ShortcutProps) {
  const {styles} = useShellStyles(createStyles, true);
  const icon = <Animated.View pointerEvents="none" style={animate && {animationName: wobble, animationDuration: 145,
    animationIterationCount: 'infinite', animationTimingFunction: 'ease-in-out', animationDirection: reverse ? 'alternate-reverse' : 'alternate'}}>
    <PinIcon key={pin.version} pin={pin} />
  </Animated.View>;
  // Keep the long-press responder mounted until the finger lifts in edit mode.
  return <View style={[styles.cell, large && styles.largeCell]}>
    <ShellPressable accessible={!editing} accessibilityElementsHidden={editing}
      importantForAccessibility={editing ? 'no-hide-descendants' : 'auto'} accessibilityRole="button" accessibilityLabel={`Open ${pin.title}`}
      accessibilityHint="Touch and hold to edit Home." accessibilityActions={unpinActions}
      onAccessibilityAction={({nativeEvent}) => { if (!disabled && nativeEvent.actionName === 'unpin') onUnpin(); }}
      testID={editing ? undefined : `home-pin-${pin.id}`} disabled={disabled}
      onPress={() => { if (!editing) onOpen(); }} onLongPress={onEdit} style={styles.shortcut}>
      {icon}<Text style={styles.label}>{pin.title}</Text>
    </ShellPressable>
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

export function Home({workspace, disabled, onOpen, onUnpin, onUndo, onOverview, onDiscover, onAudioOpen}: {
  onAudioOpen(id: string): void;
  workspace: Workspace; disabled: boolean; onOpen(pin: NappletDescriptor): void;
  onUnpin(pin: NappletDescriptor): RemovedHomePin | undefined; onUndo(removed: RemovedHomePin): boolean;
  onOverview(): void; onDiscover(): void;
}) {
  const {styles} = useShellStyles(createStyles);
  const [editing, setEditing] = useState(false);
  const [removed, setRemoved] = useState<RemovedHomePin>();
  const {fontScale} = useWindowDimensions();
  const reduced = useReducedMotion();
  const pins = pinnedNapplets(workspace);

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
  return <View style={styles.home} testID="shell-home">
    <ScrollView keyboardShouldPersistTaps="handled" style={styles.scroll} contentContainerStyle={styles.content}>
      <View style={styles.grid}>{pins.map((pin, index) => <Shortcut key={pinKey(pin)} pin={pin} large={fontScale > 1.35}
        editing={editing} reverse={index % 2 !== 0} animate={editing && !reduced && !disabled} disabled={disabled}
        onOpen={() => onOpen(pin)} onEdit={() => setEditing(true)} onUnpin={() => remove(pin)} />)}</View>
      {!editing && pins.length === 0 && <View style={styles.empty}>
        <Text style={styles.detail}>Pin a napplet from its menu to keep it on Home.</Text>
        <ShellPressable accessibilityRole="button" disabled={disabled} onPress={onDiscover} style={styles.emptyAction}>
          <Text style={styles.accent}>Discover napplets</Text>
        </ShellPressable>
      </View>}
    </ScrollView>
    {!editing && <OfflineSaveControls disabled={disabled} />}
    {!editing && <HomePlayer disabled={disabled} onOpen={onAudioOpen} />}
    {removed && <View style={styles.notice}>
      <Text style={styles.noticeText}>{removed.pin.title} unpinned</Text>
      <ShellPressable accessibilityRole="button" disabled={disabled} testID="home-undo" onPress={undo} style={styles.undo}>
        <Text style={styles.accent}>Undo</Text>
      </ShellPressable>
    </View>}
    <ShellPressable accessibilityRole="button" disabled={disabled} testID={editing ? 'home-done' : 'home-overview'}
      onPress={editing ? finish : onOverview} style={styles.footer}>
      {!editing && <GridMark />}
      <Text style={styles.footerText}>{editing ? 'Done' : 'All napplets'}</Text>
    </ShellPressable>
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
  footer: {alignSelf: 'center', flexDirection: 'row', gap: 9, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 16},
  footerText: {fontFamily: fonts.strong, fontSize: 16, color: colors.text, flexShrink: 1},
  gridMark: {flexDirection: 'row', flexWrap: 'wrap', width: 12, height: 12, gap: 2},
  gridSquare: {width: 5, height: 5, borderRadius: 1, backgroundColor: colors.text},
});
