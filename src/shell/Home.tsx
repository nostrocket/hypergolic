import {compactPublisher} from '../security/public-identity';
import { OwnerContext } from './IdentityOwnerContext';
import { useContext, useEffect, useState } from 'react';
import { Image } from 'expo-image';
import { ScrollView, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { ShellPressable } from './ShellPressable';
import { pinnedNapplets, pinKey } from './pins';
import type { NappletDescriptor, Workspace } from './workspace';
import { displayFontSize, useShellStyles, type ShellPalette, type ShellFonts } from './theme';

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
    ? <Image source={require('../../assets/brand/hypergolic-logo.png')} style={styles.spark} contentFit="contain" />
    : uri && !failed ? <Image source={{uri}} style={styles.artwork} contentFit="cover" cachePolicy="none" autoplay={false} onError={() => setFailed(true)} />
      : <Text style={styles.monogram}>{Array.from(pin.title.trim()).slice(0, 2).join('').toUpperCase()}</Text>}</View>;
}

export function Home({workspace, disabled, onOpen, onUnpin, onOverview, onDiscover}: {
  workspace: Workspace; disabled: boolean; onOpen(pin: NappletDescriptor): void;
  onUnpin(pin: NappletDescriptor): void; onOverview(): void; onDiscover(): void;
}) {
  const {styles} = useShellStyles(createStyles);
  const [editing, setEditing] = useState(false);
  const {fontScale} = useWindowDimensions();
  const pins = pinnedNapplets(workspace);
  const onlyPin = pins.length === 1 ? pins[0] : undefined;
  const starter = !editing && onlyPin?.source === 'bundled' && onlyPin.appId === 'napplet-discovery' ? onlyPin : undefined;
  return <ScrollView testID="shell-home" contentContainerStyle={styles.content}>
    <View style={styles.headingRow}>
      <Text accessibilityRole="header" style={[styles.heading, { fontSize: displayFontSize(36, fontScale) }]}>Home</Text>
      <ShellPressable accessibilityRole="button" disabled={disabled} testID="home-overview" onPress={onOverview} style={styles.action}>
        <Text style={styles.actionText}>All napplets</Text>
      </ShellPressable>
    </View>
    <View style={styles.shelf}>
      <View style={styles.headingRow}>
        <Text accessibilityRole="header" style={styles.subtitle}>Pinned napplets</Text>
        {pins.length > 0 && <ShellPressable accessibilityRole="button" accessibilityState={{expanded: editing}} disabled={disabled} testID="home-edit" onPress={() => setEditing(value => !value)} style={styles.edit}>
          <Text style={styles.actionText}>{editing ? 'Done' : 'Edit'}</Text>
        </ShellPressable>}
      </View>
      {pins.length === 0 ? <View style={styles.empty}>
        <Text style={styles.detail}>Pin a napplet from its menu to keep it on Home.</Text>
        <ShellPressable accessibilityRole="button" disabled={disabled} onPress={onDiscover} style={styles.primary}><Text style={styles.primaryText}>Discover napplets</Text></ShellPressable>
      </View> : starter ? <ShellPressable accessibilityRole="button" accessibilityLabel={`Open ${starter.title}`} accessibilityHint="Find napplets to open or pin to Home."
        disabled={disabled} testID={`home-pin-${starter.id}`} onPress={() => onOpen(starter)} style={styles.starter}>
        <PinIcon pin={starter} />
        <View style={styles.starterCopy}><Text style={styles.starterTitle}>{starter.title}</Text><Text style={styles.detail}>Find napplets for your workspace.</Text></View>
        <Text accessible={false} style={styles.chevron}>›</Text>
      </ShellPressable> : <View style={styles.grid}>{pins.map(pin => <View key={pinKey(pin)} style={[styles.cell, fontScale > 1.35 && styles.largeCell]}>
        <ShellPressable accessibilityRole="button" accessibilityLabel={`Open ${pin.title}`} testID={`home-pin-${pin.id}`} disabled={disabled || editing} onPress={() => onOpen(pin)} style={styles.shortcut}>
          <PinIcon key={`${pin.id}:${pin.version}`} pin={pin} />
          <Text style={styles.label}>{pin.title}</Text>
        </ShellPressable>
        {editing && <Text selectable style={styles.publisher}>{pin.source === 'bundled' ? 'Built into Hypergolic' : compactPublisher(pin.publisher)}</Text>}
        {editing && <ShellPressable accessibilityRole="button" accessibilityLabel={`Unpin ${pin.title}`} disabled={disabled} testID={`home-unpin-${pin.id}`} onPress={() => { onUnpin(pin); if (pins.length === 1) setEditing(false); }} style={styles.edit}><Text style={styles.actionText}>Unpin</Text></ShellPressable>}
      </View>)}</View>}
    </View>
  </ScrollView>;
}
const createStyles = (colors: ShellPalette, fonts: ShellFonts) => StyleSheet.create({
  content: { paddingHorizontal: 12, paddingTop: 14, paddingBottom: 32, gap: 16 },
  headingRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', columnGap: 12, rowGap: 4, flexWrap: 'wrap' },
  heading: { color: colors.text, fontFamily: fonts.strong },
  subtitle: { fontFamily: fonts.strong, fontSize: 19, color: colors.text, flexShrink: 1 },
  action: { paddingHorizontal: 15, justifyContent: 'center', borderRadius: 14, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.subtle },
  actionText: { fontFamily: fonts.medium, fontSize: 16, color: colors.accent },
  shelf: { alignSelf: 'stretch', padding: 14, borderRadius: 20, backgroundColor: colors.glass, borderWidth: 1, borderColor: colors.subtle },
  edit: { paddingHorizontal: 6, justifyContent: 'center', alignItems: 'center' },
  starter: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 12, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border },
  starterCopy: { flex: 1, gap: 3 },
  starterTitle: { fontFamily: fonts.strong, fontSize: 19, color: colors.text },
  chevron: { fontFamily: fonts.medium, color: colors.accent, fontSize: 24 },
  detail: { fontFamily: fonts.body, color: colors.muted, fontSize: 16, lineHeight: 22 },
  grid: { flexDirection: 'row', flexWrap: 'wrap', paddingTop: 12, rowGap: 16 },
  cell: { width: '33.333%', alignItems: 'center', paddingHorizontal: 4 }, largeCell: { width: '50%' },
  shortcut: { alignItems: 'center', gap: 8, width: '100%', paddingVertical: 4 },
  icon: { width: 58, height: 58, borderRadius: 16, backgroundColor: colors.raised, borderWidth: 1, borderColor: colors.subtle, alignItems: 'center', justifyContent: 'center' },
  artwork: { width: '100%', height: '100%', borderRadius: 15 },
  spark: { width: 36, height: 36 }, monogram: { fontFamily: fonts.strong, fontSize: 21, color: colors.text },
  label: { fontFamily: fonts.medium, fontSize: 16, lineHeight: 21, color: colors.text, textAlign: 'center' },
  publisher: { fontFamily: fonts.body, fontSize: 13, color: colors.muted, textAlign: 'center' },
  empty: { paddingVertical: 8, gap: 16 },
  primary: { alignSelf: 'flex-start', maxWidth: '100%', borderRadius: 12, justifyContent: 'center', paddingHorizontal: 16, paddingVertical: 10, backgroundColor: colors.primary },
  primaryText: { color: colors.onPrimary, fontSize: 16, fontFamily: fonts.strong },
});
