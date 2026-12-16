import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { AppState, Platform, ScrollView, StyleSheet, Text, View } from 'react-native';
import { readShellDiagnostics } from '../runtime/shell-diagnostics';
import { memoryReading, rendererEvents, responseReading } from './diagnostic-display';
import { roomTitles } from './settings-directory';
import { SettingsRoomHeader } from './SettingsRoom';
import { useShellStyles, type ShellFonts, type ShellPalette } from './theme';

type Snapshot = Awaited<ReturnType<typeof readShellDiagnostics>>;

function useDiagnosticsSnapshot() {
  const [sample, setSample] = useState<Snapshot | null>(null);
  const [status, setStatus] = useState<'loading' | 'ready' | 'failed'>('loading');
  const request = useRef(0);
  const refresh = useCallback(async () => {
    if (AppState.currentState !== 'active') return;
    const id = ++request.current;
    try {
      const data = await readShellDiagnostics();
      if (request.current !== id) return;
      setSample(data);
      setStatus('ready');
    } catch {
      if (request.current === id) setStatus('failed');
    }
  }, []);

  useEffect(() => {
    const invalidate = () => { request.current++; };
    const listener = AppState.addEventListener('change', state => {
      if (state === 'active') void refresh();
      else invalidate();
    });
    const initial = setTimeout(refresh, 0);
    return () => { clearTimeout(initial); invalidate(); listener.remove(); };
  }, [refresh]);

  return {sample, status, reload: () => { setStatus('loading'); void refresh(); }};
}

export function ShellDiagnostics({onBack}: {onBack(): void}) {
  const {styles} = useShellStyles(createStyles);
  const {sample, status, reload} = useDiagnosticsSnapshot();
  return <>
    <SettingsRoomHeader title={roomTitles.diagnostics} onBack={onBack}
      action={{label: 'Refresh', testID: 'shell-diagnostics-refresh', onPress: reload, disabled: status === 'loading'}} />
    <ScrollView contentContainerStyle={styles.body}>
      {status === 'loading' && <Text style={styles.detail} accessibilityLiveRegion="polite">Reading diagnostics…</Text>}
      {status === 'failed' && <Text style={styles.warning} accessibilityRole="alert">Couldn’t read diagnostics. Tap Refresh to try again.</Text>}
      {sample && <SnapshotDetails sample={sample} />}
    </ScrollView>
  </>;
}

function SnapshotDetails({sample}: {sample: Snapshot}) {
  const {styles} = useShellStyles(createStyles);
  return <>
    <Text testID="shell-diagnostics-updated" accessibilityLiveRegion="polite" style={styles.detail}>
      Local snapshot · {new Date(sample.sampledAt).toLocaleString()}
    </Text>
    <Group title="Memory and views" detail="The shell reading excludes separate rendering processes.">
      <Reading label={Platform.OS === 'android' ? 'Shell memory (PSS)' : 'Shell footprint'} value={memoryReading(sample.appBytes)} />
      <Reading label="Renderer memory" value={memoryReading(sample.rendererBytes)} />
      <Reading label="Ready napplet views" value={sample.views} />
      <Reading label="Covered views" value={sample.covered} />
    </Group>
    <Group title="Relay activity" detail="Current Relay and Outbox streams only. Subscriptions include paused streams.">
      <Reading label="Connections with a reply" value={sample.connections} />
      <Reading label="Subscriptions" value={sample.subscriptions} />
      <Reading label="Successful reconnects" value={sample.reconnects} />
      <Reading label="Latest time to first reply" value={responseReading(sample.responseMs)} />
    </Group>
    <Group title="Renderer history" detail="Up to 12 recent events since the shell started.">
      <View testID="shell-diagnostics-history">
        {sample.history.length === 0 && <Text style={styles.empty}>No renderer events this session.</Text>}
        {sample.history.map(entry => <Reading key={entry.id} label={rendererEvents[entry.event]} value={new Date(entry.at).toLocaleString()} />)}
      </View>
    </Group>
  </>;
}

function Group({title, detail, children}: {title: string; detail: string; children: ReactNode}) {
  const {styles} = useShellStyles(createStyles);
  return <View style={styles.group}>
    <Text accessibilityRole="header" style={styles.heading}>{title}</Text>
    {children}
    <Text style={styles.detail}>{detail}</Text>
  </View>;
}

function Reading({label, value}: {label: string; value: string | number | null}) {
  const {styles} = useShellStyles(createStyles);
  return <View accessible style={styles.row}>
    <Text style={styles.label}>{label}</Text>
    <Text style={styles.value}>{value ?? 'Unavailable'}</Text>
  </View>;
}

const createStyles = (c: ShellPalette, f: ShellFonts) => StyleSheet.create({
  body: {paddingHorizontal: 24, paddingTop: 8, paddingBottom: 40, gap: 14},
  detail: {fontFamily: f.body, color: c.muted, fontSize: 14, lineHeight: 19},
  warning: {fontFamily: f.medium, color: c.accessRequiredUnavailable, fontSize: 15},
  group: {padding: 16, backgroundColor: c.surface, borderRadius: 16},
  heading: {color: c.text, fontFamily: f.strong, fontSize: 19, marginBottom: 9},
  row: {borderTopColor: c.subtle, borderTopWidth: StyleSheet.hairlineWidth, paddingVertical: 9,
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', columnGap: 10, rowGap: 3},
  label: {fontFamily: f.body, color: c.text, fontSize: 16},
  value: {fontFamily: f.medium, color: c.accent, fontSize: 16, fontVariant: ['tabular-nums']},
  empty: {fontFamily: f.body, color: c.text, fontSize: 16, marginBottom: 6},
});
