import { useEffect, useState } from 'react';
import { StyleSheet, View, useColorScheme } from 'react-native';
import { devicePrivacy } from './security/device-privacy';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { ShellAppearance } from './shell/ShellAppearance';
import { IdentityEntry } from './shell/IdentityEntry';
import { RecoveryScreen } from './shell/RecoveryScreen';
import { shellPalette } from './shell/palette';

export default function App() {
  const colors = shellPalette(useColorScheme());
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    async function check() {
      try {
        const open = await devicePrivacy().prepare();
        if (!active) return;
        if (open) setReady(true);
        else setFailed(true);
      } catch { if (active) setFailed(true); }
    }
    void check();
    return () => { active = false; };
  }, [attempt]);
  return <GestureHandlerRootView style={styles.root}><SafeAreaProvider><ShellAppearance>
    {ready ? <IdentityEntry /> : failed ? <RecoveryScreen heading="Couldn’t open the workspace" detail="Try again to check device privacy and open your workspace."
      onRetry={() => { setFailed(false); setAttempt(value => value + 1); }} /> : <View style={[styles.root, {backgroundColor: colors.background}]} />}
  </ShellAppearance></SafeAreaProvider></GestureHandlerRootView>;
}
const styles = StyleSheet.create({ root: { flex: 1 } });
