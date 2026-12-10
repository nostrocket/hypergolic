import { useState } from 'react';
import { Keyboard, ScrollView, StyleSheet, Text } from 'react-native';
import { SettingsComposer, SettingsField, SettingsPrimary, SettingsRoomHeader } from './SettingsRoom';
import { useShellStyles, type ShellFonts, type ShellPalette } from './theme';

type Props<T> = {
  title: string; help: string; unavailable: string; invalid: string;
  field: { label: string; id: string; multiline?: boolean };
  save: { label: string; id: string };
  restore: { label: string; id: string };
  statusID: string;
  parse(input: string): T;
  saved(value: string): string;
  store: { read(): string; write(value: T): Promise<void>; restore(): Promise<void> } | null;
  onBack(): void;
};

const saveFailure = 'Could not save this change. Try again.';

function parsed<T>(input: string, parse: (input: string) => T) {
  try { return { value: parse(input) }; }
  catch { return undefined; }
}

export function BlossomSettings<T>({ title, help, unavailable, invalid, field, save, restore, statusID, parse, saved, store, onBack }: Props<T>) {
  const { styles } = useShellStyles(createStyles);
  const [savedInput, setSavedInput] = useState(() => store?.read() ?? '');
  const [input, setInput] = useState(savedInput);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const value = parsed(input, parse);
  const error = !value || status === saveFailure;
  const feedback = status || (!value ? invalid : '');
  const update = async (defaults: boolean) => {
    if (!store || busy || (!defaults && (!value || input === savedInput))) return;
    setBusy(true);
    setStatus('');
    try {
      if (defaults) await store.restore();
      else if (value) await store.write(value.value);
      const stored = store.read();
      setSavedInput(stored);
      setInput(stored);
      setStatus(saved(stored));
      Keyboard.dismiss();
    } catch { setStatus(saveFailure); }
    finally { setBusy(false); }
  };
  const apply = () => { void update(false); };
  const action = { label: restore.label, testID: restore.id, disabled: busy, onPress: () => { void update(true); } };
  return <>
    <SettingsRoomHeader title={title} onBack={onBack} {...(store && { action })} />
    <ScrollView style={styles.body} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
      <Text style={[styles.detail, styles.intro]}>{help}</Text>
      {!store && <Text style={[styles.detail, styles.intro]}>{unavailable}</Text>}
      {store && <SettingsComposer>
        <Text style={styles.label}>{field.label}</Text>
        <SettingsField accessibilityLabel={field.label} testID={field.id} value={input} autoCapitalize="none" autoCorrect={false}
          autoComplete="off" editable={!busy} onChangeText={text => { setInput(text); setStatus(''); }}
          multiline={!!field.multiline} style={field.multiline && styles.multiline}
          {...(field.multiline ? { textAlignVertical: 'top' } : { keyboardType: 'url', returnKeyType: 'done', submitBehavior: 'submit', onSubmitEditing: apply })} />
        {feedback !== '' && <Text accessibilityLiveRegion="polite" testID={statusID} style={[styles.detail, error && styles.error]}>{feedback}</Text>}
        <SettingsPrimary label={save.label} testID={save.id} disabled={busy || !value || input === savedInput} onPress={apply} />
      </SettingsComposer>}
    </ScrollView>
  </>;
}

const createStyles = (c: ShellPalette, f: ShellFonts) => StyleSheet.create({
  body: { flex: 1 },
  content: { paddingBottom: 24, gap: 16 },
  detail: { fontFamily: f.body, fontSize: 15, lineHeight: 20, color: c.muted },
  intro: { paddingHorizontal: 24 },
  label: { fontFamily: f.medium, fontSize: 16, color: c.text },
  error: { color: c.accessRequiredUnavailable },
  multiline: { minHeight: 108 },
});
