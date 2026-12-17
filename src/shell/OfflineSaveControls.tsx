import {type ReactNode, useContext, useEffect, useState} from 'react';
import {Alert, AppState, Platform, StyleSheet, Text, View} from 'react-native';
import {watchOfflineSave, type OfflineSave} from '../runtime/offline-saves';
import {OwnerContext} from './IdentityOwnerContext';
import {ShellPressable} from './ShellPressable';
import {useShellStyles, type ShellPalette, type ShellFonts} from './theme';

export function OfflineSaveControls({disabled, children}: {disabled: boolean; children?: ReactNode}) {
  const service = useContext(OwnerContext)?.offlineSaves;
  const {styles} = useShellStyles(createStyles);
  const [job, setJob] = useState<OfflineSave | null | undefined>(Platform.OS === 'android' ? undefined : null);
  const [cancelling, setCancelling] = useState(false);
  useEffect(() => {
    if (!service) return;
    let stop: (() => void) | undefined;
    const update = (state: typeof AppState.currentState) => {
      stop?.();
      stop = state === 'active' ? watchOfflineSave(service, setJob) : undefined;
    };
    const subscription = AppState.addEventListener('change', update);
    update(AppState.currentState);
    return () => { subscription.remove(); stop?.(); };
  }, [service]);
  // Only a completed native status read can confirm that Home has no download.
  if (!service || job === null) return children ?? null;
  if (!job) return null;
  const cancel = async () => {
    setCancelling(true);
    try { await service.cancel(job.id); }
    catch { Alert.alert('Could not cancel the download', 'Try the control again.'); }
    finally { setCancelling(false); }
  };
  const detail = job.state === 'waiting' ? 'Waiting for Wi-Fi' : `Downloading ${job.index + 1} of ${job.total} · ${job.progress}%`;
  return <View testID="home-offline-save" style={styles.container}>
    <View style={styles.labels}><Text style={styles.title}>Offline audio</Text><Text style={styles.detail}>{detail}</Text></View>
    <ShellPressable accessibilityRole="button" onPress={() => void cancel()} disabled={disabled || cancelling} style={styles.button}
      accessibilityLabel="Cancel audio download" testID="home-offline-save-cancel">
      <Text style={styles.buttonLabel}>Cancel</Text>
    </ShellPressable>
  </View>;
}

const createStyles = (colors: ShellPalette, fonts: ShellFonts) => StyleSheet.create({
  container: {flexDirection:'row', alignItems:'center', alignSelf:'center', width:'92%', maxWidth:520,
    marginBottom:8, paddingHorizontal:12, paddingVertical:6, borderRadius:16, backgroundColor:colors.surface},
  labels: {flex:1, gap:2},
  title: {fontFamily:fonts.strong, fontSize:16, color:colors.text},
  detail: {fontFamily:fonts.body, fontSize:14, color:colors.muted},
  button: {justifyContent:'center', paddingHorizontal:12},
  buttonLabel: {fontFamily:fonts.strong, color:colors.accent},
});
