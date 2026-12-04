import {useEffect, useRef, useState, type ReactNode} from 'react';
import {ScrollView, StyleSheet, Text, TextInput, View} from 'react-native';
import {Image} from 'expo-image';
import {SafeAreaView} from 'react-native-safe-area-context';
import type {EncounterInvite} from '../neighbor/encounter';
import {neighborLink, type NeighborLinkState} from '../neighbor/native';
import {encounterProblem, failure, formatCountdown, inviteOutcome, memberCount, phoneName, type Directory, type Failure,
  type Room} from './nearby-model';
import {Button, Notice, Sheet} from './NearbyUi';
import {ShellModal} from './ShellModal';
import {ShellPressable} from './ShellPressable';
import {useShellStyles, type ShellFonts, type ShellPalette} from './theme';
import type {InviteFlow} from './useEncounterInvite';
import type {Act} from './useNearbyDirectory';

type Fixer = (value: Failure) => void;
export interface Carriers {read: boolean; present: boolean}
type Sender = Extract<InviteFlow['screen'], {kind: 'sender'}>;

function useNow(active: boolean) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [active]);
  return now;
}

export function otherPhone(directory: Directory | null, peerKey: string | undefined) {
  const saved = directory?.peers.find(peer => peer.peerKey === peerKey);
  if (saved) return phoneName(saved);
  return peerKey ? phoneName({name: 'Nearby phone', peerKey}) : 'the other phone';
}

/** The code both phones derive for this connection. Approval is per phone; the sender and receiver each give it. */
export function CodeCheck({link, who, onDiffer, onFail}: {link: NeighborLinkState; who: string; onDiffer(): void; onFail(): void}) {
  const {styles} = useShellStyles(createStyles);
  const [busy, setBusy] = useState(false);
  async function match() {
    setBusy(true);
    try { await neighborLink.approve(link.session, link.code); } catch { onFail(); } finally { setBusy(false); }
  }
  return <View style={styles.codeBox}>
    <Text selectable testID="neighbor-code" accessibilityLabel={`Matching code ${link.code.split('').join(' ')}`} style={styles.code}>{link.code}</Text>
    <Text style={styles.muted}>Check it matches {who}’s screen</Text>
    {link.canConfirm === false
      ? <Text accessibilityLiveRegion="polite" style={styles.muted}>Waiting for the other phone to confirm.</Text>
      : <>
        <Button testID="neighbor-confirm" kind="primary" label="Codes match" disabled={busy} onPress={() => void match()} />
        <Button testID="neighbor-differ" label="They don’t match" disabled={busy} onPress={onDiffer} />
      </>}
  </View>;
}

function Muted({children}: {children: string}) {
  const {styles} = useShellStyles(createStyles);
  return <Text accessibilityLiveRegion="polite" style={styles.muted}>{children}</Text>;
}

function Step({done, active, children}: {done?: boolean; active?: boolean; children: string}) {
  const {styles} = useShellStyles(createStyles);
  return <View style={styles.step}>
    <Text accessible={false} style={[styles.mark, done && styles.markDone]}>{done ? '✓' : active ? '•' : '○'}</Text>
    <Text style={[styles.stepText, !done && !active && styles.muted]}>{children}</Text>
  </View>;
}

function Segment({tab, onPick}: {tab: 'qr' | 'tap'; onPick(tab: 'qr' | 'tap'): void}) {
  const {styles} = useShellStyles(createStyles);
  return <View style={styles.segments} accessibilityRole="tablist">
    {(['qr', 'tap'] as const).map(value => <ShellPressable key={value} accessibilityRole="tab" accessibilityState={{selected: tab === value}}
      testID={`nearby-invite-${value}`} onPress={() => onPick(value)} style={[styles.segment, tab === value && styles.segmentOn]}>
      <Text style={[styles.segmentText, tab === value && styles.segmentTextOn]}>{value === 'qr' ? 'QR code' : 'Tap phones'}</Text>
    </ShellPressable>)}
  </View>;
}

function SenderBody({screen, flow, link, directory, fix, canTap}: {
  screen: Sender; flow: InviteFlow; link: NeighborLinkState | null; directory: Directory | null; fix: Fixer; canTap: boolean;
}) {
  const {styles} = useShellStyles(createStyles);
  const room = directory?.rooms.find(item => item.channelKey === screen.channelKey);
  const status = flow.status?.role === 'sender' ? flow.status : null;
  const delivered = status?.phase === 'consumed';
  const linked = !!link && link.phase !== 'idle' && link.phase !== 'inviting';
  const now = useNow(!!screen.invite && !delivered && !linked);
  const remaining = screen.invite ? screen.invite.expiresAt - now : 0;
  const problem = flow.problem ?? encounterProblem('sender', status?.phase) ?? (screen.invite && remaining <= 0 && !delivered && !linked
    ? failure('This code expired.', 'newcode') : null);
  const them = otherPhone(directory, status?.peerKey ?? link?.peerKey);
  const outcome = delivered ? inviteOutcome(room, status?.peerKey) : null;
  const last = outcome === 'joined' ? `${them} joined` : outcome === 'declined' ? `${them} declined`
    : delivered ? 'Delivered. They can join or decline' : 'They join';
  const confirming = link?.phase === 'confirm' && !!link.code && !delivered;
  return <>
    {canTap && !delivered && !linked && <Segment tab={screen.tab} onPick={tab => tab === 'tap' ? void flow.present() : flow.showQr()} />}
    {!linked && !delivered && screen.tab === 'qr' && <>
      {screen.image ? <Image accessible accessibilityLabel="Nearby invitation QR code" testID="nearby-invite-qr" source={{uri: screen.image}}
        cachePolicy="none" contentFit="contain" style={styles.qr} /> : !problem && <Text accessibilityLiveRegion="polite" style={styles.muted}>Making a code…</Text>}
      {!!screen.invite && <>
        <Text style={styles.body}>On their phone: Nearby › Join with a code</Text>
        <View style={styles.expiry}>
          <Text accessibilityLiveRegion="polite" testID="nearby-invite-expiry" style={styles.muted}>
            {remaining > 0 ? `Expires in ${formatCountdown(remaining)}` : 'Expired'}
          </Text>
          <Button kind="text" testID="nearby-invite-new" label="New code" onPress={() => void flow.issue(screen.channelKey)} />
        </View>
      </>}
    </>}
    {!linked && !delivered && screen.tab === 'tap' && <Text accessibilityLiveRegion="polite" style={styles.body}>Hold the backs of the phones together</Text>}
    {confirming && <CodeCheck link={link} who={them} onDiffer={() => { void neighborLink.closeSession(link.session).catch(() => {}); flow.codesDiffer('newcode'); }}
      onFail={() => flow.fail(failure('The connection changed. Make a new code.', 'newcode'))} />}
    {linked && !confirming && !delivered && <Text accessibilityLiveRegion="polite" style={styles.muted}>Waiting for their phone to finish…</Text>}
    <Notice problem={problem} fix={fix} />
    <View style={styles.steps}>
      <Step done={linked || delivered} active={!linked && !delivered}>{linked || delivered ? `Scanned by ${them}` : 'Waiting for a scan'}</Step>
      <Step done={delivered} active={confirming}>Check the matching code</Step>
      <Step done={outcome === 'joined'} active={delivered && outcome === 'delivered'}>{last}</Step>
    </View>
  </>;
}

/** Full-screen sender: the code, the countdown and the three steps that follow the scan. */
export function SenderScreen({flow, directory, link, canTap, fix, onClose}: {
  flow: InviteFlow; directory: Directory | null; link: NeighborLinkState | null; canTap: boolean; fix: Fixer; onClose(): void;
}) {
  const {styles} = useShellStyles(createStyles);
  const screen = flow.screen;
  const room = screen.kind === 'sender' ? directory?.rooms.find(item => item.channelKey === screen.channelKey) : undefined;
  return <ShellModal visible={screen.kind === 'sender'} animationType="slide" presentationStyle="fullScreen" onRequestClose={onClose}>
    <SafeAreaView style={styles.screen}>
      <View style={styles.bar}>
        <Text accessibilityRole="header" numberOfLines={2} style={styles.barTitle}>{room ? `Invite to ${room.name}` : 'Invite'}</Text>
        <Button testID="nearby-invite-close" kind="text" label="Close" onPress={onClose} />
      </View>
      <ScrollView contentContainerStyle={styles.content}>
        {screen.kind === 'sender' && <SenderBody screen={screen} flow={flow} link={link} directory={directory} fix={fix} canTap={canTap} />}
      </ScrollView>
    </SafeAreaView>
  </ShellModal>;
}

/** Choose the neighborhood to invite to. A sheet, so the hub behind it keeps its layout. */
export function ChooseSheet({visible, rooms, busy, problem, onContinue, onClose, fix}: {
  visible: boolean; rooms: readonly Room[]; busy: boolean; problem: Failure | null;
  onContinue(choice: {channelKey: string} | {name: string}): void; onClose(): void; fix: Fixer;
}) {
  const {styles} = useShellStyles(createStyles);
  const [picked, setPicked] = useState<string | null>(null);
  const [name, setName] = useState('');
  const selected = picked ?? (rooms.length === 1 ? rooms[0]!.channelKey : rooms.length === 0 ? 'new' : null);
  const ready = selected === 'new' ? !!name.trim() : selected !== null;
  return <Sheet visible={visible} onClose={onClose} label="invite chooser">
    <Text accessibilityRole="header" style={styles.sheetTitle}>Invite to which neighborhood?</Text>
    {rooms.map(room => <Choice key={room.channelKey} testID={`nearby-invite-room-${room.channelKey.slice(0, 6)}`} on={selected === room.channelKey}
      title={room.name} detail={`${memberCount(room)} ${memberCount(room) === 1 ? 'member' : 'members'}`} onPress={() => setPicked(room.channelKey)} />)}
    <Choice testID="nearby-invite-new-neighborhood" on={selected === 'new'} title="New neighborhood…" onPress={() => setPicked('new')} />
    {selected === 'new' && <TextInput testID="neighbor-create-name" accessibilityLabel="Neighborhood name" placeholder="Neighborhood name" value={name}
      onChangeText={setName} maxLength={128} autoFocus style={styles.field} placeholderTextColor={styles.placeholder.color} />}
    <Notice problem={problem} fix={fix} />
    <Button testID="nearby-invite-continue" kind="primary" label="Continue" disabled={!ready || busy}
      onPress={() => onContinue(selected === 'new' ? {name: name.trim()} : {channelKey: selected!})} />
  </Sheet>;
}

function Choice({title, detail, on, onPress, testID}: {title: string; detail?: string; on: boolean; onPress(): void; testID: string}) {
  const {styles} = useShellStyles(createStyles);
  return <ShellPressable testID={testID} accessibilityRole="radio" accessibilityState={{checked: on}} onPress={onPress} style={styles.choice}>
    <View style={[styles.radio, on && styles.radioOn]}>{on && <View style={styles.radioDot} />}</View>
    <View style={styles.flex}>
      <Text style={styles.body}>{title}</Text>
      {!!detail && <Text style={styles.muted}>{detail}</Text>}
    </View>
  </ShellPressable>;
}

/** Before the camera permission prompt: say why, then open it. */
export function IntroSheet({flow, carriers, fix}: {flow: InviteFlow; carriers: Carriers; fix: Fixer}) {
  const {styles} = useShellStyles(createStyles);
  const screen = flow.screen;
  const opening = screen.kind === 'opening';
  return <Sheet visible={screen.kind === 'intro' || opening} onClose={flow.close} label="join with a code">
    <Text accessibilityRole="header" style={styles.sheetTitle}>Join with a code</Text>
    {opening ? <Text accessibilityLiveRegion="polite" style={styles.muted}>Opening camera…</Text> : flow.problem
      ? <Notice problem={flow.problem} fix={fix} />
      : <>
        <Text style={styles.body}>To scan the other phone’s code</Text>
        <Button testID="nearby-scan-invite" kind="primary" label="Open camera" onPress={() => void flow.read('scan')} />
        {carriers.read && <Button testID="nearby-read-invite" label="Tap phones instead" onPress={() => void flow.read('tap')} />}
      </>}
    {!opening && <Button testID="nearby-intro-cancel" kind="text" label="Cancel" onPress={flow.close} />}
  </Sheet>;
}

function Bullets() {
  const {styles} = useShellStyles(createStyles);
  return <View style={styles.bullets}>
    <Text style={styles.bullet}>• Shares events and files with members while you’re nearby</Text>
    <Text style={styles.bullet}>• Kept on this phone until you leave</Text>
  </View>;
}

/** The one decision a receiver makes. Used for a scanned invite and for one already waiting on this phone. */
export function JoinSheet({visible, inviter, name, onJoin, onDecline, busy, problem, fix, stage, done}: {
  visible: boolean; inviter: string; name: string; onJoin(): void; onDecline(): void; busy: boolean; problem: Failure | null; fix: Fixer;
  /** Set once the person pressed Join: replaces the bullets and Join button with the connection's progress. */
  stage?: ReactNode; done?: boolean;
}) {
  const {styles} = useShellStyles(createStyles);
  return <Sheet visible={visible} onClose={onDecline} label="invitation">
    {done ? <>
      <Text accessibilityRole="header" accessibilityLiveRegion="polite" style={styles.sheetTitle}>You joined {name}</Text>
      <Button testID="nearby-join-done" kind="primary" label="Done" onPress={onDecline} />
    </> : <>
      <Text style={styles.small}>{inviter} invited you</Text>
      <Text accessibilityRole="header" style={styles.sheetTitle}>Join {name}?</Text>
      {stage}
      <Notice problem={problem} fix={fix} />
      {!stage && <>
        <Bullets />
        <Button testID="nearby-join" kind="primary" label={`Join ${name}`} disabled={busy} onPress={onJoin} />
      </>}
      <Button testID="nearby-decline" label="Decline" disabled={busy && !stage} onPress={onDecline} />
    </>}
  </Sheet>;
}

/** A scanned invitation. Join opens the connection, then the same sheet asks for the matching code. */
export function ReceiverSheet({flow, directory, link, act, busy, fix, problem}: {
  flow: InviteFlow; directory: Directory | null; link: NeighborLinkState | null; act: Act; busy: boolean; fix: Fixer; problem: Failure | null;
}) {
  const screen = flow.screen;
  const invite: EncounterInvite | null = screen.kind === 'review' ? screen.invite : null;
  const joining = screen.kind === 'review' && screen.joining;
  const [done, setDone] = useState(false);
  const accepted = useRef(false);
  const ticket = invite ? directory?.invitations.find(row => row.peerKey === invite.issuer && row.name === invite.name) : undefined;
  useEffect(() => {
    if (!joining || !ticket || accepted.current) return;
    // The person already chose to join this named invitation from this exact phone; accept it once it arrives.
    accepted.current = true;
    void act((catalog, owner) => catalog.acceptInvite(owner, ticket.peerKey, ticket.token)).then(setDone);
  }, [joining, ticket, act]);
  useEffect(() => { if (!invite) { accepted.current = false; setDone(false); } }, [invite]);
  if (!invite) return <JoinSheet visible={false} inviter="" name="" onJoin={() => {}} onDecline={() => {}} busy={false} problem={null} fix={fix} />;
  const inviter = otherPhone(directory, invite.issuer);
  const dead = encounterProblem('receiver', flow.status?.phase);
  const confirming = joining && link?.phase === 'confirm' && !!link.code;
  const close = () => {
    // Declining mid-connection drops it; finishing keeps the new neighborhood's connection open.
    if (!done && joining && link && link.phase !== 'idle') void neighborLink.closeSession(link.session).catch(() => {});
    flow.close();
  };
  return <JoinSheet visible inviter={inviter} name={invite.name} busy={busy} done={done} problem={dead ?? problem ?? flow.problem} fix={fix}
    onJoin={() => void flow.join(invite)} onDecline={close}
    stage={!joining ? undefined : confirming
      ? <CodeCheck link={link} who={inviter} onDiffer={() => { void neighborLink.closeSession(link.session).catch(() => {}); flow.codesDiffer('scan'); }}
        onFail={() => flow.fail(failure('The connection changed. Scan the code again.', 'scan'))} />
      : dead ? <></> : <Muted>{ticket ? 'Joining…' : 'Connecting…'}</Muted>} />;
}

/** An invitation already waiting on this phone from a saved phone. No code step: the phones are paired. */
export function WaitingInviteSheet({ticket, directory, act, busy, problem, close, fix}: {
  ticket: Directory['invitations'][number] | null; directory: Directory | null; act: Act; busy: boolean; problem: Failure | null;
  close(): void; fix: Fixer;
}) {
  const [done, setDone] = useState(false);
  useEffect(() => { if (!ticket) setDone(false); }, [ticket]);
  if (!ticket) return <JoinSheet visible={false} inviter="" name="" onJoin={() => {}} onDecline={() => {}} busy={false} problem={null} fix={fix} />;
  const finish = () => { setDone(false); close(); };
  return <JoinSheet visible inviter={otherPhone(directory, ticket.peerKey)} name={ticket.name} busy={busy} done={done} problem={problem} fix={fix}
    onJoin={() => void act((catalog, owner) => catalog.acceptInvite(owner, ticket.peerKey, ticket.token)).then(ok => { if (ok) setDone(true); })}
    onDecline={() => done ? finish() : void act((catalog, owner) => catalog.declineInvite(owner, ticket.peerKey, ticket.token)).then(ok => { if (ok) finish(); })} />;
}

const createStyles = (c: ShellPalette, f: ShellFonts) => StyleSheet.create({
  screen: {flex: 1, backgroundColor: c.background},
  bar: {minHeight: 60, flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 24},
  barTitle: {flex: 1, fontFamily: f.display, color: c.text, fontSize: 24},
  content: {paddingHorizontal: 24, paddingBottom: 32, gap: 16},
  segments: {flexDirection: 'row', borderRadius: 8, backgroundColor: c.surface, padding: 3},
  segment: {flex: 1, alignItems: 'center', justifyContent: 'center', borderRadius: 6},
  segmentOn: {backgroundColor: c.raised},
  segmentText: {fontFamily: f.medium, color: c.muted, fontSize: 15},
  segmentTextOn: {color: c.text},
  qr: {alignSelf: 'center', width: '100%', maxWidth: 280, aspectRatio: 1},
  body: {fontFamily: f.body, color: c.text, fontSize: 16, lineHeight: 22},
  muted: {fontFamily: f.body, color: c.muted, fontSize: 15, lineHeight: 21},
  small: {fontFamily: f.body, color: c.muted, fontSize: 14},
  expiry: {flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between'},
  codeBox: {gap: 12, alignItems: 'stretch'},
  code: {fontFamily: f.mono, color: c.text, fontSize: 44, letterSpacing: 6, textAlign: 'center', paddingVertical: 12},
  steps: {gap: 12, marginTop: 8},
  step: {flexDirection: 'row', alignItems: 'center', gap: 12},
  mark: {width: 20, textAlign: 'center', fontFamily: f.strong, color: c.muted, fontSize: 16},
  markDone: {color: c.accessSupported},
  stepText: {flex: 1, fontFamily: f.medium, color: c.text, fontSize: 16},
  sheetTitle: {fontFamily: f.strong, color: c.text, fontSize: 22},
  choice: {flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 52},
  flex: {flex: 1},
  radio: {width: 22, height: 22, borderRadius: 11, borderWidth: 2, borderColor: c.border, alignItems: 'center', justifyContent: 'center'},
  radioOn: {borderColor: c.accent},
  radioDot: {width: 10, height: 10, borderRadius: 5, backgroundColor: c.accent},
  field: {minHeight: 49, paddingHorizontal: 12, borderWidth: 1, borderRadius: 5, borderColor: c.border, color: c.text, fontSize: 16, fontFamily: f.body},
  placeholder: {color: c.muted},
  bullets: {gap: 8},
  bullet: {fontFamily: f.body, color: c.text, fontSize: 16, lineHeight: 22},
});
