import { useCallback, useRef, useState } from 'react';
import { AccessibilityInfo, Alert, FlatList, Keyboard, Platform, StyleSheet, Text, useWindowDimensions, View, type ListRenderItemInfo } from 'react-native';
import {
  assertRelayCanBeAdded, MAX_RELAYS_PER_ROLE, normalizeRelayUrl, RelaySettingsError, type NetworkRelayMove,
  type RelayRole, type RelaySettingsService, type RelaySettingsSnapshot,
} from '../network/relay-settings';
import { SettingsComposer, SettingsField, SettingsPrimary, SettingsRoomHeader } from './SettingsRoom';
import { ShellPressable } from './ShellPressable';
import { useShellStyles, type ShellPalette, type ShellFonts } from './theme';

function relayError(error: unknown): string {
  if (error instanceof RelaySettingsError) {
    if (error.code === 'INVALID_RELAY_URL') return 'Use wss:// followed by a public host, like wss://relay.example.org.';
    if (error.code === 'DUPLICATE_RELAY') return 'That relay is already in this list.';
    if (error.code === 'RELAY_LIMIT_EXCEEDED') return 'This list can contain up to 16 relays.';
  }
  return 'The app could not confirm this change. Reopen settings to check the saved relay list.';
}

function inputError(input: string, relays: readonly string[]): string {
  if (!input) return '';
  try { assertRelayCanBeAdded(relays, normalizeRelayUrl(input)); return ''; }
  catch (error) { return relayError(error); }
}

export function RelaySettings({ service, onBack }: { service: RelaySettingsService | null; onBack(): void }) {
  const { styles } = useShellStyles(createStyles);
  if (service) return <EditableRelays service={service} onBack={onBack} />;
  return <>
    <SettingsRoomHeader title="Relays" onBack={onBack} />
    <View style={styles.header}>
      <Text style={styles.detail}>Relay choices are saved on this device.</Text>
      <Text accessibilityLiveRegion="polite" testID="relay-settings-unavailable" style={styles.error}>Saved relay settings are unavailable. Identity and napplets remain usable; signing requests cannot proceed until relay storage is available.</Text>
    </View>
  </>;
}

function EditableRelays({ service, onBack }: { service: RelaySettingsService; onBack(): void }) {
  const { styles } = useShellStyles(createStyles);
  const { fontScale } = useWindowDimensions();
  const [height, setHeight] = useState(0);
  const list = useRef<FlatList<string>>(null);
  const revealAdded = useRef(false);
  const writing = useRef(false);
  const [saved, setSaved] = useState('');
  const [expanded, setExpanded] = useState('');
  const [snapshot, setSnapshot] = useState<RelaySettingsSnapshot>(() => service.getSettings());
  const [role, setRole] = useState<RelayRole>('network');
  const [inputs, setInputs] = useState({ network: '', lookup: '' });
  const [saveError, setSaveError] = useState('');
  const [busy, setBusy] = useState(false);
  const network = role === 'network';
  const relays = network ? snapshot.networkRelays : snapshot.lookupRelays;
  const input = inputs[role];
  const compact = height > 0 && height < 320 * fontScale;
  const defaultsState = service.getCvmDefaultsState?.();

  const update = useCallback(async (action: () => Promise<RelaySettingsSnapshot>) => {
    if (writing.current) return false;
    writing.current = true;
    setBusy(true);
    setSaveError('');
    setSaved('');
    revealAdded.current = false;
    try { setSnapshot(await action()); return true; }
    catch (reason) {
      setSnapshot(service.getSettings());
      setSaveError(relayError(reason));
      return false;
    } finally { writing.current = false; setBusy(false); }
  }, [service]);
  const edit = (value: string) => {
    setSaved('');
    revealAdded.current = false;
    setInputs(current => ({ ...current, [role]: value }));
    setSaveError('');
  };
  const add = async () => {
    if (await update(() => service.addRelay(role, input))) {
      const address = normalizeRelayUrl(input);
      edit('');
      setSaved(address);
      setExpanded('');
      revealAdded.current = true;
      Keyboard.dismiss();
      if (Platform.OS === 'ios') AccessibilityInfo.announceForAccessibility(`Saved ${address} to ${role} relays on this device.`);
    }
  };
  const restore = () => {
    if (busy) return;
    Alert.alert(`Restore ${role} defaults?`, `This replaces every relay in your ${role} list on this device.`, [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Restore defaults', style: 'destructive', onPress: () => { void update(() => service.restoreDefaults(role)); } },
    ]);
  };
  const action = { label: 'Restore defaults', testID: `relay-restore-${role}`, onPress: restore, disabled: busy };
  const renderRelay = ({item, index}: ListRenderItemInfo<string>) => <RelayRow relay={item} role={role} busy={busy}
    saved={saved === item} expanded={expanded === item} toggle={() => setExpanded(expanded === item ? '' : item)}
    remove={() => { void update(() => service.removeRelay(role, item)); }}
    order={network ? {index, count: relays.length, move: direction => { void update(() => service.moveNetworkRelay(item, direction)); }} : undefined} />;
  const controls = <RelayControls role={role} busy={busy} onSelect={item => {
    if (item === role) return;
    revealAdded.current = false;
    setRole(item);
    setSaveError('');
    setSaved('');
    setExpanded('');
  }} />;
  const revealSaved = () => { if (revealAdded.current) list.current?.scrollToEnd({animated: false}); };
  return <View style={styles.room} onLayout={event => setHeight(event.nativeEvent.layout.height)}>
    <SettingsRoomHeader title="Relays" onBack={onBack} action={action} />
    <View style={styles.room}>
      {!compact && controls}
      <FlatList ref={list} key={role} data={relays} initialNumToRender={MAX_RELAYS_PER_ROLE}
        keyExtractor={relay => relay} style={styles.list} onLayout={revealSaved} onContentSizeChange={revealSaved}
        onScrollBeginDrag={() => { revealAdded.current = false; }}
        keyboardShouldPersistTaps="handled" ListHeaderComponent={<>
          {compact && controls}
          {defaultsState === 'cleared' && <Text accessibilityLiveRegion="polite" style={[styles.error, styles.items]}>Automatic relays for remote services were cleared. Check the first four Network relays.</Text>}
          {defaultsState === 'unknown' && <Text accessibilityLiveRegion="polite" style={[styles.error, styles.items]}>The app could not confirm the automatic relays for remote services.</Text>}
        </>}
        ListEmptyComponent={<Text style={[styles.detail, styles.items]}>{network ? 'No network relays. Approved signing requests cannot proceed until a network relay is added.' : 'No lookup relays. Manifest discovery will have no lookup destinations.'}</Text>}
        renderItem={renderRelay} />
      <View style={compact && styles.compactDock}>
        <RelayAddressForm role={role} relays={relays} input={input} busy={busy} saveError={saveError}
          onEdit={edit} onSave={() => { void add(); }} />
      </View>
    </View>
  </View>;
}

function RelayAddressForm({role, relays, input, busy, saveError, onEdit, onSave}: {
  role: RelayRole; relays: readonly string[]; input: string; busy: boolean; saveError: string;
  onEdit(value: string): void; onSave(): void;
}) {
  const {styles} = useShellStyles(createStyles);
  const validation = inputError(input, relays);
  const error = saveError || ('wss://'.startsWith(input) ? '' : validation);
  const disabled = busy || !input || !!validation;
  const submit = () => { if (!disabled) onSave(); };
  return <SettingsComposer>
    <Text style={styles.fieldLabel}>{role === 'network' ? 'Network relay address' : 'Lookup relay address'}</Text>
    <SettingsField accessibilityLabel={`${role === 'network' ? 'Network' : 'Lookup'} relay address`} testID={`relay-input-${role}`} autoCapitalize="none"
      autoCorrect={false} keyboardType="url" autoComplete="off" returnKeyType="done" submitBehavior="submit"
      editable={!busy} value={input} onChangeText={onEdit} onSubmitEditing={submit} placeholder="wss://" />
    {error !== '' && <Text accessibilityLiveRegion="polite" testID="relay-settings-error" style={styles.error}>{error}</Text>}
    <SettingsPrimary label={busy ? 'Saving…' : 'Save relay'} testID={`relay-add-${role}`} disabled={disabled}
      onPress={submit} />
  </SettingsComposer>;
}

function RelayControls({role, busy, onSelect}: {role: RelayRole; busy: boolean; onSelect(role: RelayRole): void}) {
  const { styles } = useShellStyles(createStyles);
  const explanation = role === 'network'
    ? 'The first two handle live reads. Approved posts can use the whole list.'
    : 'These relays help Hypergolic find published napplets.';
  return <View style={styles.header}>
    <Text style={styles.scope}>Shared by all identities on this device</Text>
    <View style={styles.segments}>
      {(['network', 'lookup'] as const).map(item => <ShellPressable key={item} accessibilityRole="tab"
        accessibilityState={{ selected: role === item }} disabled={busy} testID={`relay-role-${item}`}
        onPress={() => onSelect(item)} style={[styles.segment, role === item && styles.selectedSegment]}>
        <Text style={[styles.segmentText, role === item && styles.selectedText]}>{item === 'network' ? 'Network' : 'Lookup'}</Text>
      </ShellPressable>)}
    </View>
    <Text style={styles.detail}>{explanation}</Text>
  </View>;
}

type RelayRowProps = {
  relay: string; role: RelayRole; busy: boolean; saved: boolean; expanded: boolean; toggle(): void; remove(): void;
  order: { index: number; count: number; move(direction: NetworkRelayMove): void } | undefined;
};
function RelayRow({ relay, role, busy, saved, expanded, toggle, remove, order }: RelayRowProps) {
  const { styles } = useShellStyles(createStyles);
  return <View style={[styles.relay, saved && styles.savedRow]}>
    <View style={styles.rowLine}>
      <View style={styles.rowText}>
        <Text selectable style={styles.url}>{relay}</Text>
        {order && order.index < 2 && <Text style={styles.caption}>Live reads</Text>}
        {saved && <Text testID={`relay-saved-${role}`} accessibilityLiveRegion="polite"
          accessibilityLabel={`Saved ${relay} to ${role} relays on this device`} style={styles.saved}>Saved to {role === 'network' ? 'Network' : 'Lookup'}</Text>}
      </View>
      <ShellPressable accessibilityRole="button" accessibilityState={{expanded}} accessibilityLabel={`Edit ${relay}`}
        disabled={busy} onPress={toggle} style={styles.rowAction}><Text style={styles.rowActionText}>{expanded ? 'Done' : 'Edit'}</Text></ShellPressable>
    </View>
    {expanded && <View style={styles.rowActions}>
      {order && (['up', 'down'] as const).map(direction => <ShellPressable key={direction} accessibilityRole="button"
        accessibilityLabel={`Move ${relay} ${direction}`} testID={`relay-move-${direction}-${order.index}`}
        disabled={busy || (direction === 'up' ? order.index === 0 : order.index === order.count - 1)}
        onPress={() => order.move(direction)} style={styles.rowAction}>
        <Text style={styles.rowActionText}>{direction === 'up' ? 'Move up' : 'Move down'}</Text>
      </ShellPressable>)}
      <ShellPressable accessibilityRole="button" accessibilityLabel={`Remove ${relay}`} testID={`relay-remove-${role}`}
        disabled={busy} onPress={remove} style={styles.rowAction}><Text style={styles.rowActionText}>Remove</Text></ShellPressable>
    </View>}
  </View>;
}

const createStyles = (c: ShellPalette, f: ShellFonts) => StyleSheet.create({
  room: { flex: 1 },
  compactDock: { maxHeight: '65%' },
  header: { paddingHorizontal: 24, paddingTop: 3, paddingBottom: 16, gap: 12 },
  scope: { fontFamily: f.medium, color: c.muted, fontSize: 15 },
  fieldLabel: { fontFamily: f.strong, color: c.text, fontSize: 16 },
  detail: { fontFamily: f.body, color: c.muted, fontSize: 15, lineHeight: 20 },
  segments: { flexDirection: 'row', padding: 3, backgroundColor: c.surface, borderRadius: 12 },
  segment: { flex: 1, alignItems: 'center', justifyContent: 'center', borderRadius: 9, paddingHorizontal: 6, borderWidth: 1, borderColor: 'transparent' },
  selectedSegment: { backgroundColor: c.background, borderColor: c.accent },
  segmentText: { fontFamily: f.medium, color: c.text, fontSize: 15 },
  selectedText: { color: c.accent, fontFamily: f.strong },
  list: { flex: 1 },
  items: { paddingHorizontal: 24 },
  relay: { marginHorizontal: 24, paddingVertical: 5, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: c.subtle },
  rowLine: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  rowText: { flex: 1, paddingVertical: 4, gap: 3 },
  savedRow: { paddingHorizontal: 12, backgroundColor: c.surface, borderRadius: 12, borderWidth: 1, borderBottomWidth: 1, borderColor: c.accent },
  saved: { fontFamily: f.strong, fontSize: 14, color: c.accent },
  url: { fontFamily: f.mono, color: c.text, fontSize: 14, lineHeight: 20 },
  caption: { fontFamily: f.body, color: c.muted, fontSize: 13, lineHeight: 17 },
  rowActions: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 12 },
  rowAction: { justifyContent: 'center', alignItems: 'center' },
  rowActionText: { fontFamily: f.medium, color: c.accent, fontSize: 15 },
  error: { fontFamily: f.medium, color: c.accessRequiredUnavailable, fontSize: 14, lineHeight: 19 },
});
