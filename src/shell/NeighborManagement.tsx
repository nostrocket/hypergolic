import {useCallback, useEffect, useRef, useState, type ReactNode} from 'react';
import {StyleSheet, Switch, Text, View} from 'react-native';
import {getNeighborCatalog} from '../neighbor/catalog-native';
import type {NeighborCatalog} from '../neighbor/catalog';
import type {NeighborOwner} from '../neighbor/catalog-types';
import {refreshNearbyConnections, subscribeNearbySettings} from '../neighbor/link-service';
import {neighborLink} from '../neighbor/native';
import type {IdentityTransition} from '../security/identity-transition';
import {NeighborEncounterInvites} from './NeighborEncounterInvites';
import {ShellPressable} from './ShellPressable';
import {SettingsField, SettingsPrimary} from './SettingsRoom';
import {SettingsSection} from './SettingsSection';
import {useShellStyles, type ShellFonts, type ShellPalette} from './theme';

type Directory = Awaited<ReturnType<NeighborCatalog['management']>>;
type Write = (catalog:NeighborCatalog, owner:NeighborOwner)=>Promise<unknown>;
type Act = (write:Write)=>Promise<boolean>;
type Feedback = {directory:Directory|null; error:string; busy:boolean};

async function readDirectory(owner: NeighborOwner) {
  owner.assertActive();
  const directory = await (await getNeighborCatalog()).management(owner);
  owner.assertActive();
  return directory;
}

function useDirectory(transition:IdentityTransition) {
  const [owner]=useState(()=>transition.sessionAuthority());
  const [state,setState]=useState<Feedback>({directory:null,error:'',busy:false});
  const lifetime=useRef<{pending:boolean; read:number}|null>(null);
  const reload=useCallback(async()=>{
    const token=lifetime.current;
    if(!token)return;
    const read=++token.read;
    await readDirectory(owner).then(directory => {
      if(lifetime.current===token && read===token.read)setState(old=>({...old,directory,
        error:old.error==='Nearby settings could not be loaded.'?'':old.error}));
    }, () => {
      if(lifetime.current===token && read===token.read)setState(old=>({...old,error:'Nearby settings could not be loaded.'}));
    });
  },[owner]);
  useEffect(()=>{
    lifetime.current={pending:false,read:0};
    const stop=subscribeNearbySettings(()=>{void reload();});
    void reload();
    return ()=>{lifetime.current=null;stop();};
  },[reload]);
  async function act(write:Write):Promise<boolean> {
    const token=lifetime.current;
    if(!token || token.pending)return false;
    token.pending=true;
    setState(old=>({...old,busy:true,error:''}));
    let saved=false;
    try {
      owner.assertActive();await write(await getNeighborCatalog(),owner);saved=true;
      owner.assertActive();await refreshNearbyConnections(owner);
    } catch {
      if(lifetime.current===token)setState(old=>({...old,error:saved?'Saved on this phone. Connection updates are pending.':'Could not save this change. Try again.'}));
    } finally {
      token.pending=false;
      if(lifetime.current===token){setState(old=>({...old,busy:false}));await reload();}
    }
    return saved;
  }
  return {owner,state,act,reload};
}

function Action({label,onPress,id,disabled=false}:{label:string;onPress():void;id?:string;disabled?:boolean}) {
  const {styles}=useShellStyles(createStyles);
  return <ShellPressable accessibilityRole="button" accessibilityLabel={label} disabled={disabled} onPress={onPress} testID={id} style={styles.action}>
    <Text style={styles.actionLabel}>{label}</Text>
  </ShellPressable>;
}
function Confirm({label,detail,onConfirm,disabled=false}:{label:string;detail:string;onConfirm():Promise<boolean>;disabled?:boolean}) {
  const {styles}=useShellStyles(createStyles), [open,setOpen]=useState(false);
  if(!open)return <Action label={label} disabled={disabled} onPress={()=>setOpen(true)} />;
  async function confirm(){if(await onConfirm())setOpen(false);}
  return <View style={styles.card}><Text style={styles.detail}>{detail}</Text><View style={styles.actions}>
    <Action label={label} disabled={disabled} onPress={confirm}/><Action label="Cancel" disabled={disabled} onPress={()=>setOpen(false)}/>
  </View></View>;
}

function UpdateChoices({choice,act,busy}:{choice:Directory['nearbyChoice'];act:Act;busy:boolean}) {
  const {styles}=useShellStyles(createStyles);
  return <>
    <View style={styles.heading}><Text style={styles.detail}>Share napplet updates</Text>
      <Switch accessibilityLabel={'Share napplet updates in '+choice.name} value={choice.share} disabled={busy}
        onValueChange={enabled=>{void act((catalog,owner)=>catalog.updates.setChoice(owner,choice.channelKey,'share',enabled));}}/>
    </View>
    <View style={styles.heading}><Text style={styles.detail}>Get napplet updates</Text>
      <Switch accessibilityLabel={'Get napplet updates in '+choice.name} value={choice.get} disabled={busy}
        onValueChange={enabled=>{void act((catalog,owner)=>catalog.updates.setChoice(owner,choice.channelKey,'get',enabled));}}/>
    </View>
  </>;
}
function Proximity({enabled,choice,act,busy}:{enabled:boolean;choice:Directory['nearbyChoice'];act:Act;busy:boolean}) {
  const {styles}=useShellStyles(createStyles),[confirm,setConfirm]=useState(false);
  async function set(value:boolean) {
    const saved=await act((catalog,owner)=>catalog.setNearbyEnabled(owner,value));
    if(saved)setConfirm(false);
  }
  return <View style={styles.card}>
    <View style={styles.heading}><Text style={styles.title}>Nearby neighborhood</Text>
      <Switch accessibilityLabel="Use Nearby neighborhood" testID="neighbor-nearby-enabled" value={enabled} disabled={busy}
        onValueChange={value=>{if(value)void set(true);else setConfirm(true);}}/>
    </View>
    <Text style={styles.detail}>Share events and files with phones in proximity.</Text>
    {enabled && <UpdateChoices choice={choice} act={act} busy={busy}/>}
    {confirm && enabled && <>
      <Text style={styles.detail}>Turning this off clears the Nearby events and files stored on this phone.</Text>
      <View style={styles.actions}><Action label="Turn off Nearby" disabled={busy} onPress={()=>{void set(false);}}/>
        <Action label="Cancel" disabled={busy} onPress={()=>setConfirm(false)}/></View>
    </>}
  </View>;
}
function Invitations({rows,act,busy}:{rows:Directory['invitations'];act:Act;busy:boolean}) {
  const {styles}=useShellStyles(createStyles);
  if(!rows.length)return null;
  return <View style={styles.group}><Text accessibilityRole="header" style={styles.title}>Invitations</Text>
    {rows.map(row=><View key={row.token} style={styles.card}><Text style={styles.title}>{row.name}</Text>
      <Text style={styles.detail}>Invited by {row.peerName}</Text>
      <View style={styles.actions}>
        <Action label="Join" disabled={busy} onPress={()=>{void act((c,o)=>c.acceptInvite(o,row.peerKey,row.token));}}/>
        <Action label="Decline" disabled={busy} onPress={()=>{void act((c,o)=>c.declineInvite(o,row.peerKey,row.token));}}/>
      </View>
    </View>)}
  </View>;
}
function PeerSettings({peer,act,busy,id}:{peer:Directory['peers'][number];act:Act;busy:boolean;id:string}) {
  const {styles}=useShellStyles(createStyles),[draft,setName]=useState<string|null>(null);
  const name=draft??peer.nickname;
  async function saveName() {
    if(await act((c,o)=>c.renamePeer(o,peer.peerKey,name.trim()||null)))setName(null);
  }
  async function forget() {
    return act(async(c,o)=>{
      if(peer.session)await neighborLink.closeSession(peer.session);
      o.assertActive(); await c.forgetPeer(o,peer.peerKey);
    });
  }
  return <SettingsSection id={id} title={peer.name} detail={peer.session?'Connected':'Offline'}>
    <SettingsField value={name} onChangeText={setName} maxLength={128} accessibilityLabel="Name on this phone" placeholder="Name on this phone"/>
    <View style={styles.actions}>
      <Action label="Save name" disabled={busy || name.trim()===peer.nickname}
        onPress={saveName}/>
      {peer.session && <Action label="Disconnect" disabled={busy} onPress={()=>{void act(()=>neighborLink.closeSession(peer.session!));}}/>}
    </View>
    <Confirm label="Forget phone" disabled={busy} detail={'Remove '+peer.name+' and its neighborhood connections from Hypergolic on this phone?'} onConfirm={forget}/>
  </SettingsSection>;
}
function Phones({directory,act,busy}:{directory:Directory;act:Act;busy:boolean}) {
  const {styles}=useShellStyles(createStyles);
  const connected=directory.peers.filter(peer=>peer.session);
  const saved=directory.peers.filter(peer=>!peer.session);
  return <>
    {(connected.length>0 || directory.encounters.length>0) && <Text accessibilityRole="header" style={styles.title}>Connected phones</Text>}
    {connected.map((peer,index)=><PeerSettings key={peer.peerKey} id={'nearby-connected-'+index} peer={peer} act={act} busy={busy}/>)}
    {directory.encounters.map(peer=><View key={peer.session} style={styles.card}><Text style={styles.title}>{peer.name}</Text>
      <Text style={styles.detail}>Temporary connection</Text>
      <Action label="Disconnect" disabled={busy} onPress={()=>{void act(()=>neighborLink.closeSession(peer.session));}}/></View>)}
    {saved.length>0 && <Text accessibilityRole="header" style={styles.title}>Saved phones</Text>}
    {saved.map((peer,index)=><PeerSettings key={peer.peerKey} id={'nearby-saved-'+index} peer={peer} act={act} busy={busy}/>)}
  </>;
}
function CreateRoom({act,busy}:{act:Act;busy:boolean}) {
  const {styles}=useShellStyles(createStyles),[name,setName]=useState(''),[auto,setAuto]=useState(false);
  async function create() {
    if(await act((c,o)=>c.createManaged(o,name.trim(),auto)))setName('');
  }
  return <SettingsSection id="nearby-new" title="Add a neighborhood" detail="Start one or join by name">
    <SettingsField value={name} onChangeText={setName} maxLength={128} accessibilityLabel="Neighborhood name" placeholder="Neighborhood name" testID="neighbor-create-name"/>
    <View style={styles.heading}><Text style={styles.title}>Join by name</Text>
      <Switch accessibilityLabel="Join by name" value={auto} disabled={busy} onValueChange={setAuto}/></View>
    <Text style={styles.detail}>{auto?'Connect with peers who carry the same neighborhood name.':'Share this neighborhood by invitation.'}</Text>
    <SettingsPrimary label={auto?'Join neighborhood':'Create neighborhood'} testID="neighbor-create-confirm" onPress={create} disabled={busy||!name.trim()}/>
  </SettingsSection>;
}
function RoomSettings({room,peers,act,busy,index}:{room:Directory['rooms'][number];peers:Directory['peers'];act:Act;busy:boolean;index:number}) {
  const {styles}=useShellStyles(createStyles);
  const carrying=new Set(room.carriers), pending=new Set(room.invited);
  return <SettingsSection id={'nearby-room-'+index} title={room.name} detail={room.reachable+' reachable · '+(room.autoAccept?'Joined by name':'By invitation')}>
    <UpdateChoices choice={room} act={act} busy={busy}/>
    {peers.map(peer=>carrying.has(peer.peerKey)
      ? <Text key={peer.peerKey} style={styles.detail}>{peer.name} · {peer.session?'Connected':'Offline'}</Text>
      : pending.has(peer.peerKey)
      ? <Text key={peer.peerKey} style={styles.detail}>{peer.name} · Invitation pending</Text>
      : <Action key={peer.peerKey} label={'Invite '+peer.name} disabled={busy} onPress={()=>{void act((c,o)=>c.inviteManaged(o,room.channelKey,peer.peerKey));}}/>)}
    <Confirm label="Leave neighborhood" disabled={busy} detail={'Leave '+room.name+' on all connections and clear its local events and files?'}
      onConfirm={()=>act((c,o)=>c.leaveManaged(o,room.channelKey))}/>
  </SettingsSection>;
}
export function NeighborManagement({transition, connect, pairing}:{transition:IdentityTransition; connect():Promise<void>; pairing:ReactNode}) {
  const {styles}=useShellStyles(createStyles), {owner,state,act,reload}=useDirectory(transition);
  const directory=state.directory;
  return <>
    {directory?.proximityAvailable && <NeighborEncounterInvites owner={owner} rooms={directory.rooms} connect={connect}/>}
    {pairing}
    {!!state.error && <Text accessibilityLiveRegion="polite" style={styles.detail}>{state.error}</Text>}
    {!directory && !!state.error && <Action label="Retry" onPress={reload}/>}
    {directory && <>
      <Invitations rows={directory.invitations} act={act} busy={state.busy}/>
      {directory.proximityAvailable && <Proximity enabled={directory.nearbyEnabled} choice={directory.nearbyChoice} act={act} busy={state.busy}/>}
      <Phones directory={directory} act={act} busy={state.busy}/>
      <Text accessibilityRole="header" style={styles.title}>Neighborhoods</Text>
      {directory.rooms.map((room,index)=><RoomSettings key={room.channelKey} room={room} peers={directory.peers} act={act} busy={state.busy} index={index}/>)}
      <CreateRoom act={act} busy={state.busy}/>
    </>}
  </>;
}
const createStyles=(c:ShellPalette,f:ShellFonts)=>StyleSheet.create({
  group:{gap:12},card:{gap:6,paddingVertical:10},heading:{flexDirection:'row',alignItems:'center',justifyContent:'space-between',gap:12},
  title:{fontFamily:f.medium,color:c.text,fontSize:16,flexShrink:1},detail:{fontFamily:f.body,color:c.muted,fontSize:14,lineHeight:20},
  actions:{flexDirection:'row',flexWrap:'wrap',gap:16},action:{minHeight:44,justifyContent:'center'},
  actionLabel:{fontFamily:f.medium,color:c.accent,fontSize:15},
});
