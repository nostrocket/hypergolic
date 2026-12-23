import {useCallback, useEffect, useRef, useState} from 'react';
import {AppState, StyleSheet, Text, View} from 'react-native';
import type {SavedDataService, SavedNapplet} from '../napplets/saved-data';
import {compactPublisher} from '../security/public-identity';
import {formatBytes} from './nearby-model';
import {ShellPressable} from './ShellPressable';
import {useShellStyles, type ShellFonts, type ShellPalette} from './theme';

type State = Readonly<{rows: readonly SavedNapplet[] | null; busy: boolean; status: string}>;
const idOf = (row: SavedNapplet) => row.publisher + '-' + row.appId;

function Row({row, busy, remove}: {row: SavedNapplet; busy: boolean; remove(row: SavedNapplet): void}) {
  const {styles} = useShellStyles(createStyles);
  const [confirming, confirm] = useState(false);
  const id = idOf(row), open = row.openCards > 0;
  return <View testID={'saved-data-' + id} style={styles.card}>
    <Text style={styles.title}>{row.title}</Text>
    <Text style={styles.detail}>{row.bytes ? formatBytes(row.bytes) : 'Settings only'} · {row.builtIn ? 'Included with Hypergolic' : compactPublisher(row.publisher)}</Text>
    {open && <Text style={styles.detail}>Close this napplet’s open {row.openCards === 1 ? 'card' : 'cards'} to remove its data.</Text>}
    {confirming && !open ? <>
      <Text accessibilityLiveRegion="polite" style={styles.warning}>Permanently delete everything {row.title} saved for this identity, including files and settings? Its permissions, offline audio and Home shortcut stay.</Text>
      <View style={styles.actions}>
        <ShellPressable testID={'saved-data-keep-' + id} accessibilityRole="button" accessibilityLabel={'Keep data for ' + row.title} disabled={busy}
          onPress={() => confirm(false)} style={styles.button}><Text style={styles.action}>Keep</Text></ShellPressable>
        <ShellPressable testID={'saved-data-delete-' + id} accessibilityRole="button" accessibilityLabel={'Permanently delete data for ' + row.title} disabled={busy}
          onPress={() => remove(row)} style={[styles.button, busy && styles.disabled]}><Text style={styles.danger}>Delete permanently</Text></ShellPressable>
      </View>
    </> : <ShellPressable testID={'saved-data-remove-' + id} accessibilityRole="button" accessibilityLabel={'Remove data for ' + row.title}
      accessibilityState={{disabled: busy || open}} disabled={busy || open} onPress={() => confirm(true)} style={[styles.button, (busy || open) && styles.disabled]}>
      <Text style={styles.action}>Remove data</Text>
    </ShellPressable>}
  </View>;
}

/** Lists what each napplet saved for the selected identity, largest first. */
export function SavedDataSettings({service}: {service: SavedDataService}) {
  const {styles} = useShellStyles(createStyles);
  const [state, setState] = useState<State>({rows: null, busy: true, status: ''});
  const pending = useRef<AbortController | null>(null);
  const run = useCallback((action: (signal: AbortSignal) => Promise<readonly SavedNapplet[]>, done: string, failed: string) => {
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    setState(previous => ({...previous, busy: true, status: ''}));
    void action(controller.signal).then(rows => ({rows, status: done}), () => ({status: failed}))
      .then(next => { if (!controller.signal.aborted) setState(previous => ({...previous, ...next, busy: false})); });
  }, []);
  useEffect(() => {
    const refresh = () => run(signal => service.list({signal}), '', 'Saved data is unavailable. Reopen Settings to try again.');
    refresh();
    const subscription = AppState.addEventListener('change', next => { if (next === 'active') refresh(); else pending.current?.abort(); });
    return () => { pending.current?.abort(); subscription.remove(); };
  }, [run, service]);
  const remove = (row: SavedNapplet) => run(signal => service.remove(row, {signal}), `Data removed for ${row.title}.`,
    'The data may not be fully removed. Try again.');
  const {rows, busy, status} = state;
  const [proof, setProof] = useState("");
  return <View style={styles.group}>
    <Text style={styles.detail}>What each napplet saved for this identity on this device. An update keeps one previous copy, which counts towards the size.</Text>
    {service.proof && <ShellPressable testID="update-proof" accessibilityRole="button" onPress={() => { void service.proof!().then(setProof, error => setProof("FAILED " + String(error))); }} style={styles.button}><Text style={styles.action}>Run update proof</Text></ShellPressable>}
    {proof !== "" && <Text testID="update-proof-result" style={styles.detail}>{proof}</Text>}
    {rows?.map(row => <Row key={idOf(row)} row={row} busy={busy} remove={remove}/>)}
    {rows?.length === 0 && <Text testID="saved-data-empty" style={styles.detail}>No napplet has saved anything for this identity.</Text>}
    {status !== '' && <Text testID="saved-data-status" accessibilityLiveRegion="polite" style={styles.detail}>{status}</Text>}
  </View>;
}

const createStyles = (colors: ShellPalette, fonts: ShellFonts) => StyleSheet.create({
  group: {gap: 12},
  card: {gap: 6, padding: 16, borderRadius: 16, backgroundColor: colors.surface},
  title: {fontFamily: fonts.strong, fontSize: 17, color: colors.text},
  detail: {fontFamily: fonts.body, fontSize: 15, lineHeight: 22, color: colors.muted},
  warning: {fontFamily: fonts.medium, fontSize: 15, lineHeight: 22, color: colors.text},
  actions: {flexDirection: 'row', flexWrap: 'wrap', columnGap: 24},
  button: {minHeight: 48, justifyContent: 'center'},
  action: {fontFamily: fonts.medium, fontSize: 16, color: colors.accent},
  danger: {fontFamily: fonts.strong, fontSize: 16, color: colors.accent},
  disabled: {opacity: 0.5},
});
