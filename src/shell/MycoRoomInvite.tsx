import {useState} from 'react';
import {Text} from 'react-native';
import {previewMycoInvite} from '../neighbor/myco-invite';
import {SettingsField,SettingsPrimary} from './SettingsRoom';
import {useShellStyles} from './theme';

export function MycoRoomInvite({join}:{join:(json:string)=>Promise<void>}) {
  const [input,setInput]=useState('');
  const [busy,setBusy]=useState(false);
  const preview=previewMycoInvite(input);
  const {colors}=useShellStyles(()=>({}));
  async function submit() {
    if (!preview || busy) return;
    setBusy(true);
    try { await join(preview.json); }
    finally { setBusy(false); }
  }
  return <>
    <SettingsField testID="myco-room-invite" accessibilityLabel="Myco room invitation" placeholder="Paste a Myco room invitation"
      value={input} maxLength={16384} onChangeText={setInput} autoCorrect={false} secureTextEntry/>
    {input.length>0 && !preview && <Text style={{color:colors.text}}>Use an invitation for one named neighborhood.</Text>}
    <SettingsPrimary label={preview ? 'Join '+preview.name+' over FIPS' : 'Join Myco room over FIPS'} testID="myco-room-join"
      onPress={()=>void submit()} disabled={!preview || busy}/>
  </>;
}
