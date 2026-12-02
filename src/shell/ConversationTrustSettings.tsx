import { useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { requireOptionalNativeModule } from 'expo';
import type { VaultSnapshot } from '../security/identity-vault-model';
import { publishedAppLabel } from '../napplets/published-identity';
import type { NappletDescriptor } from './workspace';
import { SettingsPrimary } from './SettingsRoom';
import { SettingsSection } from './SettingsSection';
import { useShellStyles, type ShellFonts, type ShellPalette } from './theme';

interface TrustModule {
  listConversationTrustAsync(user:string,vaultId:string,revision:number):Promise<string>;
  revokeConversationTrustAsync(user:string,vaultId:string,revision:number,id:string):Promise<string>;
}
type Grant = {id:string; appId:string; publisher:string; version:string; room:string; kind:number; group:string};
const signer = requireOptionalNativeModule<TrustModule>('HypergolicSignerCore');

export function ConversationTrustSettings({vault,napplets}: {vault:VaultSnapshot;napplets:readonly NappletDescriptor[]}) {
  if (!signer?.listConversationTrustAsync) return null;
  return <SettingsSection id="conversation-permissions" title="Private conversations" detail="Manage which napplets can send messages for this account.">
    <Grants key={JSON.stringify([vault.vaultId,vault.selectedPubkey,vault.revision])} vault={vault} native={signer} napplets={napplets}/>
  </SettingsSection>;
}
function tagSummary(raw:string):string {
  if (!raw) return '';
  try {
    const tags:unknown = JSON.parse(raw);
    if (!Array.isArray(tags)) return '';
    const labels:string[] = [];
    for (const tag of tags) {
      if (!Array.isArray(tag) || tag.length !== 2 || typeof tag[1] !== 'string') continue;
      const label = tag[0] === 'h' ? 'Group' : tag[0] === 't' ? 'Topic' : tag[0] === 'n' ? 'Display name' : '';
      if (label) labels.push(label + ' ' + tag[1]);
    }
    return labels.join(' · ');
  } catch { return ''; }
}
function Grants({vault,native,napplets}: {vault:VaultSnapshot; native:TrustModule;napplets:readonly NappletDescriptor[]}) {
  const {styles} = useShellStyles(createStyles);
  const [grants,setGrants] = useState<Grant[]|null>(null);
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState('');
  const {selectedPubkey:user,vaultId,revision} = vault;
  useEffect(() => {
    let active = true;
    void native.listConversationTrustAsync(user,vaultId,revision).then(raw => {
      if (active) setGrants(JSON.parse(raw) as Grant[]);
    }).catch(() => { if (active) setError('Conversation permissions could not be loaded.'); });
    return () => { active = false; };
  },[native,user,vaultId,revision]);
  async function revoke(id:string) {
    setBusy(true); setError('');
    try { setGrants(JSON.parse(await native.revokeConversationTrustAsync(user,vaultId,revision,id)) as Grant[]); }
    catch { setError('Could not revoke this permission. Try again.'); }
    finally { setBusy(false); }
  }
  return <View style={styles.list}>
    {error !== '' && <Text accessibilityLiveRegion="polite" style={styles.detail}>{error}</Text>}
    {grants?.length === 0 && <Text style={styles.detail}>Each conversation currently asks for approval.</Text>}
    {grants?.map(row => <View key={row.id} style={styles.row}>
      <Text style={styles.title}>{napplets.find(app => app.appId === row.appId && app.publisher === row.publisher && app.version === row.version)?.title ?? publishedAppLabel(row.appId)} · {row.room}</Text>
      <Text style={styles.detail}>{row.kind === 9 ? 'Group chat' : 'Text notes'} · This device</Text>
      {row.group !== '' && <Text style={styles.detail}>{tagSummary(row.group)}</Text>}
      <Text selectable style={styles.detail}>Publisher {row.publisher.slice(0,12)}… · Version {row.version.slice(0,12)}…</Text>
      <SettingsPrimary testID="conversation-trust-revoke" label="Revoke access" disabled={busy} onPress={() => {void revoke(row.id);}} />
    </View>)}
  </View>;
}
const createStyles = (colors:ShellPalette,fonts:ShellFonts) => StyleSheet.create({
  list:{gap:18},row:{gap:8},title:{fontFamily:fonts.strong,fontSize:16,color:colors.text},
  detail:{fontFamily:fonts.body,fontSize:14,color:colors.muted},
});
