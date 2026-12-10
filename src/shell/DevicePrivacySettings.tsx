import {useEffect, useRef, useState} from 'react';
import {StyleSheet, Text, View} from 'react-native';
import {devicePrivacy, type DevicePrivacyPreferences} from '../security/device-privacy';
import {SettingsSwitch} from './SettingsRoom';
import {ShellPressable} from './ShellPressable';
import {useShellStyles, type ShellFonts, type ShellPalette} from './theme';

const options = [
  ['workspace', 'Lock Hypergolic', 'Require authentication on launch, after a minute away, or when you lock your phone.'],
  ['local', 'Confirm local signatures', 'Authenticate for each reviewed event signed with this account’s local key.'],
  ['external', 'Confirm before opening an external signer', 'Require this device’s confirmation before sending this account’s reviewed event to its signer.'],
] as const;

type PrivacyState = {pubkey: string; preferences: DevicePrivacyPreferences | null; message: string; busy: boolean; field?: keyof DevicePrivacyPreferences};

export function useDevicePrivacyPreferences(pubkey: string) {
  const [state, setState] = useState<PrivacyState | null>(null);
  const [attempt, setAttempt] = useState(0);
  const owner = useRef<{pubkey: string; busy: boolean} | null>(null);
  const current = state?.pubkey === pubkey ? state : null;
  const preferences = current?.preferences ?? null;

  useEffect(() => {
    let active = true;
    const session = {pubkey, busy: false};
    owner.current = session;
    async function read() {
      let result: DevicePrivacyPreferences | null = null;
      let message = '';
      try { result = await devicePrivacy().preferences(pubkey); }
      catch { message = 'Privacy settings could not be read.'; }
      if (active) setState({pubkey, preferences: result, message, busy: false});
    }
    void read();
    return () => { active = false; owner.current = null; };
  }, [pubkey, attempt]);

  async function toggle(mode: keyof DevicePrivacyPreferences, value: boolean) {
    const session = owner.current;
    if (!session || session.pubkey !== pubkey || session.busy || !preferences || value === preferences[mode]) return;
    session.busy = true;
    setState({pubkey, preferences, message: '', busy: true});
    let next = preferences;
    let message = '';
    try {
      if (await devicePrivacy().configure(mode, pubkey, value)) next = {...preferences, [mode]: value};
      else message = `Change wasn’t confirmed. This setting is still ${preferences[mode] ? 'on' : 'off'}.`;
    } catch { message = 'Device confirmation is unavailable.'; }
    session.busy = false;
    if (owner.current === session) setState({pubkey, preferences: next, message, busy: false, field: mode});
  }

  async function lockNow() {
    const session = owner.current;
    if (!session || session.pubkey !== pubkey || session.busy || !preferences?.workspace) return;
    try { await devicePrivacy().lock(); }
    catch {
      if (owner.current === session) setState({pubkey, preferences, busy: false, message: 'Hypergolic could not lock.'});
    }
  }
  return {preferences, message: current?.message ?? '', field: current?.field, busy: current?.busy ?? false, toggle, lockNow,
    retry: () => { setState(null); setAttempt(value => value + 1); }};
}

export function DevicePrivacySettings({privacy}: {privacy: ReturnType<typeof useDevicePrivacyPreferences>}) {
  const {styles} = useShellStyles(createStyles);
  const {preferences, busy, message, field, toggle, lockNow, retry} = privacy;
  if (!preferences) return <View style={styles.group}>
    <Text accessibilityLiveRegion="polite" style={styles.detail}>{message || 'Reading privacy settings…'}</Text>
    {!!message && <ShellPressable accessibilityRole="button" testID="device-privacy-retry" onPress={retry} style={styles.lockAction}>
      <Text style={styles.actionLabel}>Try again</Text>
    </ShellPressable>}
  </View>;
  return <View style={styles.groups}>
    {options.map(([mode, title, helper]) => <View key={mode}>
      {mode !== 'external' && <Text accessibilityRole="header" style={styles.heading}>{mode === 'workspace' ? 'This device' : 'Signing for this identity'}</Text>}
      <View style={[styles.group, mode === 'local' && styles.first, mode === 'external' && styles.last]}>
        <View style={styles.row}>
          <ShellPressable accessible={false} accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
            focusable={false} disabled={busy} onPress={() => { void toggle(mode, !preferences[mode]); }} style={styles.copy}>
            <Text style={styles.label}>{title}</Text>
            <Text style={styles.detail}>{helper}</Text>
          </ShellPressable>
          <SettingsSwitch testID={`device-privacy-${mode}`} accessibilityLabel={title} accessibilityHint={helper}
            disabled={busy} value={preferences[mode]} onValueChange={value => { void toggle(mode, value); }} />
        </View>
        {mode === 'workspace' && preferences.workspace && <ShellPressable accessibilityRole="button" testID="device-privacy-lock-now"
          disabled={busy} onPress={() => { void lockNow(); }} style={styles.lockAction}>
          <Text style={styles.actionLabel}>Lock now</Text>
        </ShellPressable>}
        {!!message && (field ?? 'workspace') === mode && <Text accessibilityLiveRegion="polite" style={styles.feedback}>{message}</Text>}
      </View>
    </View>)}
  </View>;
}

const createStyles = (colors: ShellPalette, fonts: ShellFonts) => StyleSheet.create({
  groups: {gap: 0},
  heading: {fontFamily: fonts.strong, color: colors.text, fontSize: 18, marginBottom: 8, marginTop: 12},
  group: {backgroundColor: colors.surface, borderRadius: 16, paddingHorizontal: 16, paddingVertical: 14, gap: 8},
  first: {borderBottomLeftRadius: 0, borderBottomRightRadius: 0},
  last: {borderTopLeftRadius: 0, borderTopRightRadius: 0, borderTopWidth: StyleSheet.hairlineWidth, borderColor: colors.subtle},
  row: {flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 48},
  copy: {flex: 1, gap: 4, justifyContent: 'center'},
  label: {fontFamily: fonts.medium, color: colors.text, fontSize: 17, lineHeight: 22},
  detail: {fontFamily: fonts.body, color: colors.muted, fontSize: 14, lineHeight: 20},
  feedback: {fontFamily: fonts.medium, color: colors.accessRequiredUnavailable, fontSize: 15},
  lockAction: {alignSelf: 'flex-start', justifyContent: 'center'},
  actionLabel: {fontFamily: fonts.medium, color: colors.accent, fontSize: 16},
});
