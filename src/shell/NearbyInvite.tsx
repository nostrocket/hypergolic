import {useEffect, useRef, useState, type ReactNode} from 'react';
import {ScrollView, StyleSheet, Text, TextInput, View} from 'react-native';
import {Image} from 'expo-image';
import {SafeAreaView} from 'react-native-safe-area-context';
import type {EncounterInvite} from '../neighbor/encounter';
import {neighborLink, type NeighborLinkState} from '../neighbor/native';
import {receiverView, failure, formatCountdown, memberCount, otherPhone, receivedEncounterTicket, senderView, type Directory, type Failure, type Room,
  type SenderView} from './nearby-model';
import {Button, Notice, Sheet} from './NearbyUi';
import {ShellModal} from './ShellModal';
import {ShellPressable} from './ShellPressable';
import {useShellStyles, type ShellFonts, type ShellPalette} from './theme';
import {receiverSheetVisible, type InviteFlow} from './useEncounterInvite';
import type {Act} from './useNearbyDirectory';

type Fixer = (value: Failure) => void;
export interface Carriers {read: boolean; present: boolean}
type Sender = Extract<InviteFlow['screen'], {kind: 'sender'}>;

/** Whole-second clock that only ticks while a countdown is on screen. */
function useClock(active: boolean) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [active]);
  return now;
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

function QrPanel({screen, view, flow}: {screen: Sender; view: SenderView; flow: InviteFlow}) {
  const {styles} = useShellStyles(createStyles);
  return <>
    {screen.image ? <Image accessible accessibilityLabel="Nearby invitation QR code" testID="nearby-invite-qr" source={{uri: screen.image}}
      cachePolicy="none" contentFit="contain" style={styles.qr} /> : !view.problem && <Muted>Making a code…</Muted>}
    {!!screen.invite && <>
      <Text style={styles.body}>On their phone: Nearby › Join with a code</Text>
      <View style={styles.expiry}>
        <Text accessibilityLiveRegion="polite" testID="nearby-invite-expiry" style={styles.muted}>
          {view.remaining > 0 ? `Expires in ${formatCountdown(view.remaining)}` : 'Expired'}
        </Text>
        <Button kind="text" testID="nearby-invite-new" label="New code" onPress={() => void flow.issue(screen.channelKey)} />
      </View>
    </>}
  </>;
}

function Steps({view, active}: {view: SenderView; active: boolean}) {
  const {styles} = useShellStyles(createStyles);
  const done = view.delivered;
  return <View style={styles.steps}>
    <Step done={done} active={!done}>{done ? `Scanned by ${view.them}` : 'Waiting for a scan'}</Step>
    <Step done={view.delivered} active={active}>Check the matching code</Step>
    <Step done={view.outcome === 'joined'} active={view.outcome === 'delivered'}>{view.last}</Step>
  </View>;
}

function OpenPanel({screen, view, flow, canTap}: {screen: Sender; view: SenderView; flow: InviteFlow; canTap: boolean}) {
  return <>
    {canTap && <Segment tab={screen.tab} onPick={tab => tab === 'tap' ? void flow.present() : flow.showQr()} />}
    {screen.tab === 'qr' ? <QrPanel screen={screen} view={view} flow={flow} /> : <Muted>Hold the backs of the phones together</Muted>}
  </>;
}

function LinkedPanel({view, link, flow}: {view: SenderView; link: NeighborLinkState | null; flow: InviteFlow}) {
  if (view.confirming && link) {
    return <CodeCheck link={link} who={view.them}
      onDiffer={() => { void neighborLink.closeSession(link.session).catch(() => {}); flow.codesDiffer('newcode'); }}
      onFail={() => flow.fail(failure('The connection changed. Make a new code.', 'newcode'))} />;
  }
  return null;
}

function SenderBody({screen, flow, link, directory, fix, canTap}: {
  screen: Sender; flow: InviteFlow; link: NeighborLinkState | null; directory: Directory | null; fix: Fixer; canTap: boolean;
}) {
  const status = flow.status?.role === 'sender' ? flow.status : null;
  const room = directory?.rooms.find(item => item.channelKey === screen.channelKey);
  const now = useClock(!!screen.invite && status?.phase === 'showing');
  const view = senderView({invite: screen.invite, status, link, session: screen.session, room, directory, now, flowProblem: flow.problem});
  return <>
    {!view.problem && !view.delivered && <>
      <LinkedPanel view={view} link={link} flow={flow} />
      <OpenPanel screen={screen} view={view} flow={flow} canTap={canTap} />
    </>}
    <Notice problem={view.problem} fix={fix} />
    {(view.problem?.fix === 'settings' || view.problem?.fix === 'bluetooth') &&
      <Button label="Try again" onPress={() => void flow.issue(screen.channelKey)} />}
    {!view.problem && <Steps view={view} active={view.confirming} />}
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
      onChangeText={setName} maxLength={128} style={styles.field} placeholderTextColor={styles.placeholder.color} />}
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
function IntroContent({flow, carriers, fix}: {flow: InviteFlow; carriers: Carriers; fix: Fixer}) {
  const {styles} = useShellStyles(createStyles);
  const screen = flow.screen;
  const opening = screen.kind === 'opening';
  return <>
    <Text accessibilityRole="header" style={styles.sheetTitle}>Join with a code</Text>
    {opening ? <Text accessibilityLiveRegion="polite" style={styles.muted}>Opening camera…</Text> : flow.problem
      ? <Notice problem={flow.problem} fix={fix} />
      : <>
        <Text style={styles.body}>To scan the other phone’s code</Text>
        <Button testID="nearby-scan-invite" kind="primary" label="Open camera" onPress={() => void flow.read('scan')} />
        {carriers.read && <Button testID="nearby-read-invite" label="Tap phones instead" onPress={() => void flow.read('tap')} />}
      </>}
    {!opening && <Button testID="nearby-intro-cancel" kind="text" label="Cancel" onPress={flow.close} />}
  </>;
}

function Bullets() {
  const {styles} = useShellStyles(createStyles);
  return <View style={styles.bullets}>
    <Text style={styles.bullet}>• Shares events and files with members while you’re nearby</Text>
    <Text style={styles.bullet}>• Kept on this phone until you leave</Text>
  </View>;
}

/** The one decision a receiver makes. Used for a scanned invite and for one already waiting on this phone. */
function JoinContent({inviter, name, onJoin, onDecline, busy, problem, fix, progress, done, showJoin = true}: {
  inviter: string; name: string; onJoin(): void; onDecline(): void; busy: boolean; problem: Failure | null; fix: Fixer;
  progress?: ReactNode; done?: boolean; showJoin?: boolean;
}) {
  const {styles} = useShellStyles(createStyles);
  return <>
    {done ? <>
      <Text accessibilityRole="header" accessibilityLiveRegion="polite" style={styles.sheetTitle}>You joined {name}</Text>
      <Button testID="nearby-join-done" kind="primary" label="Done" onPress={onDecline} />
    </> : <>
      <Text style={styles.small}>{inviter} invited you</Text>
      <Text accessibilityRole="header" style={styles.sheetTitle}>Join {name}?</Text>
      {progress}
      <Notice problem={problem} fix={fix} />
      {showJoin && !progress && <>
        <Bullets />
        <Button testID="nearby-join" kind="primary" label={`Join ${name}`} disabled={busy} onPress={onJoin} />
      </>}
      <Button testID="nearby-decline" label="Decline" disabled={busy && !progress} onPress={onDecline} />
    </>}
  </>;
}

/** Keep the presenting sheet mounted while the native reader returns to the invitation review. */
export function ReceiverSheet(props: {
  flow: InviteFlow; carriers: Carriers; directory: Directory | null; link: NeighborLinkState | null;
  act: Act; busy: boolean; fix: Fixer; problem: Failure | null; clear(): void;
}) {
  const {flow, busy, link} = props;
  const screen = flow.screen;
  const reviewing = screen.kind === 'review';
  function close() {
    if (reviewing) {
      if (busy) return;
      if (screen.session && screen.session === link?.session && flow.status?.phase !== 'received') void neighborLink.closeSession(link.session).catch(() => {});
      props.clear();
    }
    flow.close();
  }
  return <Sheet visible={receiverSheetVisible(screen)}
    onClose={close} label={reviewing ? 'invitation' : 'join with a code'}>
    {reviewing
      ? <ReceiverBody key={screen.invite.uri} {...props} invite={screen.invite} joining={screen.joining} session={screen.session} close={close} />
      : <IntroContent flow={flow} carriers={props.carriers} fix={props.fix} />}
  </Sheet>;
}

function useEncounterTicket(ticket: Directory['invitations'][number] | undefined, act: Act, enabled: boolean) {
  const [done, setDone] = useState(false);
  const accepted = useRef(false);
  useEffect(() => {
    if (!enabled || !ticket || accepted.current) return;
    accepted.current = true;
    void act((catalog, owner) => catalog.acceptInvite(owner, ticket.peerKey, ticket.token), () => setDone(true));
  }, [enabled, ticket, act]);
  return done;
}

function ReceiverProgress({flow, link, inviter, waitingForSave}: {
  flow: InviteFlow; link: NeighborLinkState | null; inviter: string; waitingForSave: boolean;
}) {
  if (link?.phase === 'confirm' && link.code) {
    return <CodeCheck link={link} who={inviter}
      onDiffer={() => { void neighborLink.closeSession(link.session).catch(() => {}); flow.codesDiffer('scan'); }}
      onFail={() => flow.fail(failure('The connection changed. Scan the code again.', 'scan'))} />;
  }
  return <Muted>{waitingForSave ? 'Joining…' : 'Connecting…'}</Muted>;
}

function ReceiverBody({flow, directory, link, act, busy, fix, problem, close, invite, joining, session}: {
  flow: InviteFlow; directory: Directory | null; link: NeighborLinkState | null; act: Act; busy: boolean; fix: Fixer; problem: Failure | null;
  invite: EncounterInvite; joining: boolean; session: string | undefined; close(): void;
}) {
  const ticket = receivedEncounterTicket(directory, flow.status, invite.issuer);
  const done = useEncounterTicket(ticket, act, joining && !busy);
  const inviter = otherPhone(directory, invite.issuer);
  const phase = flow.status?.phase;
  const received = phase === 'received';
  if (received && !ticket && !done && !busy && !problem) {
    return <>
      <Muted>Invitation received. Open Invitations in Nearby to review and join.</Muted>
      <Button kind="primary" label="Back to Nearby" onPress={close} />
    </>;
  }
  const view = receiverView(link, session, phase);
  const progress = joining && !view.ended && !flow.problem && <ReceiverProgress flow={flow} link={view.link} inviter={inviter} waitingForSave={!!ticket} />;
  return <JoinContent inviter={inviter} name={invite.name} busy={busy} done={done}
    problem={view.ended ?? problem ?? flow.problem} fix={fix}
    onJoin={() => void flow.join(invite)} onDecline={close} progress={progress} showJoin={view.canJoin} />;
}

/** An invitation already waiting on this phone from a saved phone. No code step: the phones are paired. */
export function WaitingInviteSheet(props: {
  ticket: Directory['invitations'][number] | null; directory: Directory | null; act: Act; busy: boolean; problem: Failure | null;
  close(): void; fix: Fixer;
}) {
  if (!props.ticket) return null;
  return <WaitingBody key={props.ticket.token} {...props} ticket={props.ticket} />;
}

function WaitingBody({ticket, directory, act, busy, problem, close, fix}: {
  ticket: Directory['invitations'][number]; directory: Directory | null; act: Act; busy: boolean; problem: Failure | null; close(): void; fix: Fixer;
}) {
  const [done, setDone] = useState(false);
  const join = () => void act((catalog, owner) => catalog.acceptInvite(owner, ticket.peerKey, ticket.token)).then(setDone);
  // Android Back and a tap outside only put the invitation away. Refusing it takes the Decline button.
  const leave = () => { if (!busy) close(); };
  const decline = () => done ? close() : void act((catalog, owner) => catalog.declineInvite(owner, ticket.peerKey, ticket.token)).then(ok => { if (ok) close(); });
  return <Sheet visible onClose={leave} label="invitation">
    <JoinContent inviter={otherPhone(directory, ticket.peerKey)} name={ticket.name} busy={busy} done={done} problem={problem} fix={fix}
      onJoin={join} onDecline={decline} />
  </Sheet>;
}

const createStyles = (c: ShellPalette, f: ShellFonts) => StyleSheet.create({
  screen: {flex: 1, backgroundColor: c.background},
  bar: {minHeight: 60, flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 24},
  barTitle: {flex: 1, fontFamily: f.display, color: c.text, fontSize: 24},
  content: {paddingHorizontal: 24, paddingBottom: 32, gap: 16},
  segments: {flexDirection: 'row', borderRadius: 12, backgroundColor: c.surface, padding: 3},
  segment: {flex: 1, alignItems: 'center', justifyContent: 'center', borderRadius: 10, paddingVertical: 6},
  segmentOn: {backgroundColor: c.raised},
  segmentText: {fontFamily: f.medium, color: c.muted, fontSize: 15},
  segmentTextOn: {color: c.accent},
  qr: {alignSelf: 'center', width: '100%', maxWidth: 280, aspectRatio: 1},
  body: {fontFamily: f.body, color: c.text, fontSize: 16, lineHeight: 22},
  muted: {fontFamily: f.body, color: c.muted, fontSize: 15, lineHeight: 21},
  small: {fontFamily: f.body, color: c.muted, fontSize: 14},
  expiry: {flexDirection: 'row', flexWrap: 'wrap', gap: 8, alignItems: 'center', justifyContent: 'space-between'},
  codeBox: {gap: 12, alignItems: 'stretch'},
  code: {fontFamily: f.mono, color: c.text, fontSize: 36, letterSpacing: 3, textAlign: 'center', paddingVertical: 12},
  steps: {gap: 12, marginTop: 8},
  step: {flexDirection: 'row', alignItems: 'center', gap: 12},
  mark: {minWidth: 20, textAlign: 'center', fontFamily: f.strong, color: c.muted, fontSize: 16},
  markDone: {color: c.accessSupported},
  stepText: {flex: 1, fontFamily: f.medium, color: c.text, fontSize: 16},
  sheetTitle: {fontFamily: f.strong, color: c.text, fontSize: 22},
  choice: {flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 52},
  flex: {flex: 1},
  radio: {width: 22, height: 22, borderRadius: 11, borderWidth: 2, borderColor: c.border, alignItems: 'center', justifyContent: 'center'},
  radioOn: {borderColor: c.accent},
  radioDot: {width: 10, height: 10, borderRadius: 5, backgroundColor: c.accent},
  field: {minHeight: 49, paddingHorizontal: 12, borderWidth: 1, borderRadius: 10, borderColor: c.border, color: c.text, fontSize: 16, fontFamily: f.body},
  placeholder: {color: c.muted},
  bullets: {gap: 8},
  bullet: {fontFamily: f.body, color: c.text, fontSize: 16, lineHeight: 22},
});
