import {useCallback, useEffect, useState, useSyncExternalStore} from 'react';
import {AppState, FlatList, StyleSheet, Text, View} from 'react-native';
import {Image} from 'expo-image';
import {SafeAreaView} from 'react-native-safe-area-context';
import {accessIconUri, outlineIconUri} from '../shell/access-icon';
import {SettingsField, SettingsPrimary, SettingsRoomHeader} from '../shell/SettingsRoom';
import {ShellModal} from '../shell/ShellModal';
import {ShellPressable} from '../shell/ShellPressable';
import {useShellStyles, type ShellPalette, type ShellFonts} from '../shell/theme';
import {DEVICE_FILE,filePicker} from './file-picker';

const rowKey = (name: string) => name;
const pageOutline = 'M5 2.5h9l5 5V21H5z M14 3v5h5';

function DocumentSelection({choice}: {choice: NonNullable<ReturnType<typeof filePicker.snapshot>>}) {
  const [editedName,setName] = useState<string | null>(null);
  const name = editedName ?? choice.suggestedName;
  const {styles,colors} = useShellStyles(createStyles);
  const fileIcon = outlineIconUri(pageOutline,colors.text);
  const dismiss = useCallback(() => choice.finish(null),[choice]);
  const renderDocument = useCallback(({item}: {item:string}) => (
    <ShellPressable accessibilityRole="button" accessibilityLabel={item} style={styles.row}
      onPress={() => choice.save ? setName(item) : choice.finish(item)}>
      <Image accessible={false} source={{uri:fileIcon}} style={styles.icon} />
      <Text style={styles.rowText}>{item}</Text>
    </ShellPressable>
  ),[choice,fileIcon,styles]);
  useEffect(() => {
    const listener = AppState.addEventListener('change',state => { if (state !== 'active') dismiss(); });
    return () => listener.remove();
  },[dismiss]);
  return <ShellModal visible animationType="slide" presentationStyle="pageSheet" onRequestClose={dismiss}>
    <SafeAreaView style={styles.screen} onAccessibilityEscape={dismiss}>
      <SettingsRoomHeader title={choice.save ? 'Choose a save location' : 'Open a document'} onBack={dismiss} />
      <View style={styles.content}>
        <Text style={styles.label}>Documents for {choice.app}</Text>
        {(choice.names.length > 0 || !choice.save) && <FlatList style={styles.panel} contentContainerStyle={styles.rows}
          data={choice.names} keyExtractor={rowKey} keyboardShouldPersistTaps="handled" renderItem={renderDocument}
          ItemSeparatorComponent={Divider}
          ListEmptyComponent={<Text style={styles.empty}>This folder is empty.</Text>}
          ListFooterComponent={choice.deviceFiles ? <>
            <Divider />
            <ShellPressable accessibilityRole="button" accessibilityLabel="Browse device files" style={styles.row}
              onPress={() => choice.finish(DEVICE_FILE)}>
              <Image accessible={false} source={{uri:accessIconUri('fs',colors.text)}} style={styles.icon} />
              <Text style={styles.rowText}>Browse device files</Text>
              <Text accessible={false} style={styles.chevron}>›</Text>
            </ShellPressable>
          </> : undefined} />}
        {choice.save && <>
          <SettingsField accessibilityLabel="File name" value={name} onChangeText={setName} maxLength={255} />
          <SettingsPrimary testID="document-choose-file" label="Choose file" disabled={!name} onPress={() => choice.finish(name)} />
        </>}
      </View>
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

const createStyles = (colors:ShellPalette, fonts:ShellFonts) => StyleSheet.create({
  screen:{flex:1,backgroundColor:colors.background},
  content:{flex:1,paddingHorizontal:18,paddingTop:7,gap:12,paddingBottom:12},
  label:{fontFamily:fonts.body,fontSize:16,color:colors.muted},
  panel:{flexGrow:0,flexShrink:1,borderWidth:1,borderRadius:5,borderColor:colors.border,backgroundColor:colors.surface},
  rows:{paddingHorizontal:16},
  row:{minHeight:56,paddingVertical:12,flexDirection:'row',gap:16,alignItems:'center'},
  rowText:{flex:1,fontFamily:fonts.body,fontSize:17,color:colors.text},
  icon:{width:22,height:22},
  chevron:{fontFamily:fonts.body,fontSize:20,color:colors.muted},
  divider:{height:1,backgroundColor:colors.subtle},
  empty:{paddingVertical:14,fontFamily:fonts.body,fontSize:16,color:colors.muted},
});
