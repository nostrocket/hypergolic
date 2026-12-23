import {publishedAppLabel} from '../napplets/published-identity';
import {useState, useSyncExternalStore} from 'react';
import { StyleSheet, Text, View} from 'react-native';
import { ShellPressable as Pressable } from './ShellPressable';
import type {IdentityListAccess, IdentityListOwner} from '../identity/identity-permissions';
import {formatNpub} from '../security/public-identity';
import { useShellStyles, type ShellPalette, type ShellFonts } from './theme';
export function IdentityListSettings({service, user}: {service: IdentityListAccess | null; user: string}) {
  const { styles } = useShellStyles(createStyles);
  return service ? <Available service={service} user={user} /> : <Text style={styles.text}>Identity list permissions are unavailable.</Text>;
}
function label(grant: IdentityListOwner): string {
  switch (grant.scope) {
    case 'zaps': return 'Zap receipts';
    case 'blocks': return 'Blocked accounts';
    case 'relay-direct': return 'Private messages';
    default: return 'Public lists';
  }
}
function Available({service, user}: {service: IdentityListAccess; user: string}) {
  const { styles } = useShellStyles(createStyles);
  const state = useSyncExternalStore(service.subscribe, service.getSnapshot), [failure, setFailure] = useState('');
  const grants = state.grants.filter(value => value.user === user);
  return <View style={styles.section}>
    <Text accessibilityRole="header" style={styles.title}>{grants.some(grant => grant.scope) ? 'Account data permissions' : 'Public list permissions'}</Text>
    <Text style={styles.text}>Remembered permissions for the selected identity.</Text>
    {grants.length === 0 && <Text style={styles.text}>No remembered permissions.</Text>}
    {grants.map(grant => <View key={JSON.stringify([grant.publisher, grant.appId, grant.scope, grant.version])} style={styles.row}>
      <Text selectable style={styles.text}>{publishedAppLabel(grant.appId)}</Text><Text style={styles.text}>{label(grant)}{grant.version && ' · Only version ' + grant.version.slice(0, 8)}</Text><Text selectable style={styles.mono}>{formatNpub(grant.publisher)}</Text>
      {state.denied.some(value => value.publisher === grant.publisher && value.appId === grant.appId && value.user === grant.user && value.scope === grant.scope && value.version === grant.version) && <Text style={styles.text}>Access is denied in this session. Retry to save revocation.</Text>}
      <Pressable accessibilityRole="button" accessibilityLabel={'Revoke ' + label(grant).toLowerCase() + ' for ' + publishedAppLabel(grant.appId)} accessibilityState={{disabled: state.busy}} disabled={state.busy} style={styles.button} onPress={() => {
        setFailure(''); void service.revoke(grant).catch(() => setFailure('List access could not be revoked.'));
      }}><Text style={styles.action}>Revoke {label(grant).toLowerCase()} access</Text></Pressable>
    </View>)}
    {(state.error || failure) && <Text accessibilityLiveRegion="polite" style={styles.text}>{state.error ?? failure}</Text>}
  </View>;
}
const createStyles = (colors: ShellPalette, fonts: ShellFonts) => StyleSheet.create({
  section: {gap: 8, padding: 16, borderRadius: 16, backgroundColor: colors.surface},
  row: {gap: 8, borderTopWidth: StyleSheet.hairlineWidth, borderColor: colors.subtle, paddingTop: 12},
  title: {fontFamily: fonts.strong, color: colors.text, fontSize: 18},
  text: {fontFamily: fonts.body, color: colors.muted, fontSize: 15, lineHeight: 22},
  mono: {fontFamily: fonts.mono, color: colors.text, fontSize: 13},
  button: {minHeight: 48, justifyContent: 'center'},
  action: {fontFamily: fonts.medium, color: colors.accent, fontSize: 16},
});
