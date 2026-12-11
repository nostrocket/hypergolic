import {useCallback, useEffect, useRef, useState, useSyncExternalStore} from 'react';
import {AppState, FlatList, StyleSheet, Text, View} from 'react-native';
import {Image} from 'expo-image';
import {SafeAreaView} from 'react-native-safe-area-context';
import {accessIconUri, outlineIconUri} from '../shell/access-icon';
import {SettingsField, SettingsPrimary, SettingsRoomHeader} from '../shell/SettingsRoom';
import { SettingsKeyboardViewport } from '../shell/SettingsKeyboardViewport';
import {ShellModal} from '../shell/ShellModal';
import {ShellPressable} from '../shell/ShellPressable';
import {useShellStyles, type ShellPalette, type ShellFonts} from '../shell/theme';
import {DEVICE_FILE,filePicker} from './file-picker';

const rowKey = (name: string) => name;
const pageOutline = 'M5 2.5h9l5 5V21H5z M14 3v5h5';

function DocumentSelection({choice}: {choice: NonNullable<ReturnType<typeof filePicker.snapshot>>}) {
  const list = useRef<FlatList<string>>(null);
  const [editedName,setName] = useState<string | null>(null);
  const [selected,setSelected] = useState<string[]>([]);
  const name = editedName ?? choice.suggestedName;
  const {styles,colors} = useShellStyles(createStyles);
  const fileIcon = outlineIconUri(pageOutline,colors.text);
  const dismiss = useCallback(() => choice.finish(null),[choice]);
  const renderDocument = useCallback(({item}: {item:string}) => (
    <ShellPressable accessibilityRole={choice.multiple ? 'checkbox' : 'button'} accessibilityState={choice.multiple ? {checked:selected.includes(item)} : {}}
      accessibilityLabel={item === '/' ? 'Documents' : item} style={styles.row}
      onPress={() => {
        if (choice.multiple) {
          setSelected(previous => previous.includes(item) ? previous.filter(name => name !== item) : [...previous,item]);
          return;
        }
        if (!choice.save) { choice.finish(item); return; }
        setName(item);
        list.current?.scrollToOffset({offset: 0, animated: false});
      }}>
      <Image accessible={false} source={{uri:fileIcon}} style={styles.icon} />
      <Text style={styles.rowText}>{item === '/' ? 'Documents' : item}</Text>
      {choice.multiple && selected.includes(item) && <Text accessibilityElementsHidden style={styles.chevron}>✓</Text>}
    </ShellPressable>
  ),[choice,fileIcon,styles,selected]);
  useEffect(() => {
    const listener = AppState.addEventListener('change',state => { if (state !== 'active') dismiss(); });
    return () => listener.remove();
  },[dismiss]);
  return <ShellModal visible animationType="slide" presentationStyle="pageSheet" onRequestClose={dismiss}>
    <SafeAreaView style={styles.screen} onAccessibilityEscape={dismiss}>
      <SettingsRoomHeader title={choice.directory ? 'Choose a folder' : choice.multiple ? 'Choose documents' : choice.save ? 'Choose a save location' : 'Open a document'} onBack={dismiss} />
      <SettingsKeyboardViewport>
        <FlatList ref={list} data={choice.names} renderItem={renderDocument} keyExtractor={rowKey}
          contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled"
          ListHeaderComponent={<View style={styles.header}>
            <Text style={styles.label}>Documents for {choice.app}</Text>
            {choice.multiple && <SettingsPrimary testID="document-open-selected" label="Open selected documents" disabled={!selected.length} onPress={() => choice.finish(selected)} />}
            {choice.save && <>
              <Text style={styles.fieldLabel}>File name</Text>
              <SettingsField accessibilityLabel="File name" value={name} onChangeText={setName} maxLength={255} />
              <SettingsPrimary testID="document-choose-file" label="Choose file" disabled={!name} onPress={() => choice.finish(name)} />
            </>}
          </View>}
          ItemSeparatorComponent={Divider}
          ListEmptyComponent={choice.save ? undefined : <Text style={styles.empty}>This folder is empty.</Text>}
          ListFooterComponent={choice.deviceFiles ? <ShellPressable accessibilityRole="button"
            accessibilityLabel="Browse device files" style={[styles.row, styles.browse]} onPress={() => choice.finish(DEVICE_FILE)}>
            <Image accessible={false} source={{uri:accessIconUri('fs',colors.text)}} style={styles.icon} />
            <Text style={styles.rowText}>Browse device files</Text>
            <Text accessible={false} style={styles.chevron}>›</Text>
          </ShellPressable> : undefined} />
      </SettingsKeyboardViewport>
    </SafeAreaView>
  </ShellModal>;
}

function Divider() {
  const {styles} = useShellStyles(createStyles);
  return <View style={styles.divider} />;
}

export function FilePickerView() {
  const choice = useSyncExternalStore(filePicker.subscribe,filePicker.snapshot);
  return choice ? <DocumentSelection choice={choice} /> : null;
}

const createStyles = (colors: ShellPalette, fonts: ShellFonts) => StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.background },
  content: { padding: 20 },
  header: { gap: 8, marginBottom: 16 },
  label: { fontFamily: fonts.strong, fontSize: 18, color: colors.text },
  fieldLabel: { marginTop: 6, fontFamily: fonts.medium, fontSize: 15, color: colors.muted },
  row: { paddingHorizontal: 14, paddingVertical: 12, minHeight: 54, flexDirection: 'row', alignItems: 'center', gap: 14, backgroundColor: colors.surface, borderRadius: 12 },
  rowText: { flex: 1, fontFamily: fonts.body, fontSize: 17, color: colors.text },
  browse: { marginTop: 12, borderWidth: 1, borderColor: colors.border },
  icon: { width: 22, height: 22 },
  chevron: { fontFamily: fonts.medium, fontSize: 20, color: colors.accent },
  divider: { height: 4 },
  empty: { paddingVertical: 14, fontFamily: fonts.body, fontSize: 16, color: colors.muted },
});
