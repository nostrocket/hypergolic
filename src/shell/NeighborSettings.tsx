import {useCallback, useEffect, useRef, useState} from 'react';
import {BackHandler, ScrollView, StyleSheet, Text, TextInput} from 'react-native';
import {neighborLink, type NeighborLinkState} from '../neighbor/native';
import type {IdentityTransition} from '../security/identity-transition';
import {useIdentityOwner} from './IdentityOwnerContext';
import {nearbyInviteCarriers as carriers} from './nearby-invite-carriers';
import {openConnection, openInviteConnection, runSystemFix} from './nearby-link';
import {asFailure, backPage, confirmCopy, failure, hubPage, livePage, pageTitle, type Confirm, type Failure, type LinkMode, type Page} from './nearby-model';
import {ConnectPage, SearchPage} from './NearbyConnect';
import {ChooseSheet, ReceiverSheet, SenderScreen, WaitingInviteSheet} from './NearbyInvite';
import {HubPage, NeighborhoodPage, PhonePage, UpdatesPage} from './NearbyPages';
import {Button, Dialog, Notice, Sheet, SwitchRow} from './NearbyUi';
import {SettingsRoomHeader} from './SettingsRoom';
import {useShellStyles, type ShellFonts, type ShellPalette} from './theme';
import {useEncounterInvite, type InviteFlow} from './useEncounterInvite';
import {useNearbyDirectory, type NearbyDirectory} from './useNearbyDirectory';
import {useNearbyLink} from './useNearbyLink';

const unsupported = {'older-android': 'Nearby needs Android 12 or later.', 'no-radio': 'This phone has no Bluetooth Low Energy radio.',
  unavailable: 'Nearby is not available on this phone.'} as const;

interface Sheets {creating: boolean; waiting: string | null; create(open: boolean): void; wait(token: string | null): void}
interface Ctx {
  dir: NearbyDirectory; link: NeighborLinkState | null; flow: InviteFlow; sheets: Sheets; confirmation: ReturnType<typeof useConfirm>;
  go(page: Page): void; fix(value: Failure): void;
}

function useBackPage(page: Page, back: () => void) {
  useEffect(() => {
    if (page.name === 'hub') return;
    // Android back steps out of a Nearby page before it leaves the room.
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => { back(); return true; });
    return () => subscription.remove();
  }, [page, back]);
}

/** A search that never connected ends when its page closes, whether by going back or leaving settings. */
function useSearch(transition: IdentityTransition, page: Page, link: NeighborLinkState | null) {
  const [problem, setProblem] = useState<Failure | null>(null);
  const pending = useRef<AbortController | null>(null);
  const live = useRef({searching: false, connected: false});
  useEffect(() => { live.current = {searching: page.name === 'search', connected: link?.phase === 'connected'}; });
  useEffect(() => () => {
    pending.current?.abort();
    if (live.current.searching && !live.current.connected) void neighborLink.close().catch(() => {});
  }, []);
  async function start(mode: LinkMode) {
    if (pending.current) return;
    const attempt = new AbortController();
    pending.current = attempt;
    setProblem(null);
    try { await openConnection(transition, mode, attempt.signal); }
    catch (reason) {
      if (!attempt.signal.aborted) setProblem(asFailure(reason, failure('Couldn’t start searching.', 'retry')));
    } finally {
      if (pending.current === attempt) pending.current = null;
    }
  }
  const stop = useCallback(() => {
    pending.current?.abort();
    pending.current = null;
    if (link && link.phase !== 'connected' && link.phase !== 'idle') void neighborLink.close().catch(() => {});
  }, [link]);
  return {problem, start, stop};
}

/** The destructive confirmations. The dialog stays open, with its error, until the change is saved. */
function useConfirm(dir: NearbyDirectory, setPage: (page: Page) => void) {
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  const directory = dir.state.directory;
  async function run() {
    if (!confirm) return;
    const saved = await dir.act(async (catalog, owner) => {
      if (confirm.kind === 'off') { await catalog.setNearbyEnabled(owner, false); return; }
      if (confirm.kind === 'leave') { await catalog.leaveManaged(owner, confirm.channelKey); return; }
      const session = directory?.peers.find(row => row.peerKey === confirm.peerKey)?.session;
      if (session) await neighborLink.closeSession(session);
      owner.assertActive();
      await catalog.forgetPeer(owner, confirm.peerKey);
    });
    if (!saved) return;
    setConfirm(null);
    if (confirm.kind !== 'off') setPage(hubPage);
  }
  return {confirm, ask: (value: Confirm) => { dir.clear(); setConfirm(value); }, cancel: () => { dir.clear(); setConfirm(null); }, run};
}

function useSheets(dir: NearbyDirectory): Sheets {
  const [creating, setCreating] = useState(false);
  const [waiting, setWaiting] = useState<string | null>(null);
  return {creating, waiting, create: open => { dir.clear(); setCreating(open); }, wait: token => { dir.clear(); setWaiting(token); }};
}

export function NeighborSettings({onBack}: {onBack(): void}) {
  const {transition} = useIdentityOwner();
  const {styles} = useShellStyles(createStyles);
  const dir = useNearbyDirectory(transition);
  const {link} = useNearbyLink();
  const [page, setPage] = useState<Page>(hubPage);
  const flow = useEncounterInvite(dir.owner, (role, signal) => openInviteConnection(transition, role, signal));
  const search = useSearch(transition, page, link);
  const confirmation = useConfirm(dir, setPage);
  const sheets = useSheets(dir);
  const {directory, problem} = dir.state;
  const {clear} = dir;
  const {stop} = search;
  const shown = livePage(page, directory);

  const go = useCallback((next: Page) => {
    clear();
    if (page.name === 'search' && next.name !== 'search') stop();
    setPage(next);
  }, [clear, page.name, stop]);
  const back = useCallback(() => go(backPage(page)), [go, page]);
  useBackPage(page, back);

  /** One handler for every fix button. Retry repeats the directory write if that failed, otherwise the invite step. */
  function fix(value: Failure) {
    if (value.fix === 'settings' || value.fix === 'bluetooth') runSystemFix(value.fix);
    else if (value.fix === 'retry') { if (problem) dir.again(); else flow.again(); }
    else if (value.fix === 'qr') flow.showQr();
    else if (value.fix === 'scan') { void neighborLink.close().catch(() => {}); flow.intro(); }
    else if (flow.screen.kind === 'sender') void flow.issue(flow.screen.channelKey);
  }
  const ctx: Ctx = {dir, link, flow, sheets, confirmation, go, fix};
  return <>
    <SettingsRoomHeader title={pageTitle(shown, directory)} onBack={shown.name === 'hub' ? onBack : back} />
    <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
      {directory ? <PageBody ctx={ctx} page={shown} search={search} />
        : problem ? <Notice problem={problem} fix={fix} /> : <Text style={styles.helper}>Loading…</Text>}
    </ScrollView>
    <Overlays ctx={ctx} />
  </>;
}

function PageBody({ctx, page, search}: {ctx: Ctx; page: Page; search: ReturnType<typeof useSearch>}) {
  const {dir, link, flow, sheets, confirmation, go, fix} = ctx;
  const {directory, usage, busy} = dir.state;
  if (!directory) return null;
  // Only the top-most surface shows an error, so a dialog or sheet keeps its own.
  const shown = confirmation.confirm || sheets.creating || sheets.waiting || flow.screen.kind !== 'idle' ? null : dir.state.problem;
  const confirm = confirmation.ask;
  if (page.name === 'hub') {
    return <><Notice problem={shown} fix={fix} /><HubPage directory={directory} link={link} supported={unsupported[neighborLink.proximity() as keyof typeof unsupported] ?? null}
      nearbyEnabled={directory.nearbyEnabled}
      open={{room: channelKey => go({name: 'neighborhood', channelKey}), phone: peerKey => go({name: 'phone', peerKey}),
        connect: () => go({name: 'connect'}), updates: () => go({name: 'updates'})}}
      invite={() => flow.start()} join={flow.intro} create={() => sheets.create(true)}
      waiting={sheets.wait} turnOn={() => void dir.act((catalog, owner) => catalog.setNearbyEnabled(owner, true))}
      turnOff={() => confirm({kind: 'off'})} /></>;
  }
  if (page.name === 'neighborhood') {
    const room = directory.rooms.find(row => row.channelKey === page.channelKey);
    return room && <NeighborhoodPage room={room} directory={directory} usage={usage} act={dir.act} busy={busy} problem={shown} fix={fix}
      invite={() => flow.start(room.channelKey)} leave={() => confirm({kind: 'leave', channelKey: room.channelKey})} />;
  }
  if (page.name === 'phone') {
    const phone = directory.peers.find(row => row.peerKey === page.peerKey);
    return phone && <PhonePage phone={phone} act={dir.act} busy={busy} problem={shown} fix={fix}
      forget={() => confirm({kind: 'forget', peerKey: phone.peerKey})} />;
  }
  if (page.name === 'connect') {
    return <ConnectPage directory={directory} link={link} fips={neighborLink.supportsFips()}
      open={mode => { go({name: 'search', mode}); void search.start(mode); }} />;
  }
  if (page.name === 'search') {
    return <SearchPage directory={directory} link={link} problem={search.problem} retry={() => void search.start(page.mode)} />;
  }
  return <UpdatesPage directory={directory} act={dir.act} busy={busy} problem={shown} fix={fix} />;
}

function Overlays({ctx}: {ctx: Ctx}) {
  const {dir, link, flow, sheets, confirmation, fix} = ctx;
  const {directory, usage, busy, problem} = dir.state;
  const [nfc] = useState(() => ({read: carriers.canReadTag(), present: carriers.canPresentTag()}));
  const {confirm} = confirmation;
  const copy = confirm ? confirmCopy(confirm, directory, usage) : {title: '', body: '', confirm: ''};
  const choosing = flow.screen.kind === 'choose';
  async function choose(choice: {channelKey: string} | {name: string}) {
    const channelKey = 'channelKey' in choice ? choice.channelKey : await dir.create(choice.name, false);
    if (channelKey) void flow.issue(channelKey);
  }
  function closeSender() {
    // Leaving before the invitation was delivered also stops waiting for a phone.
    const delivered = flow.status?.role === 'sender' && flow.status.phase === 'consumed';
    if (!delivered && link && link.phase !== 'idle') void neighborLink.close().catch(() => {});
    flow.close();
  }
  return <>
    <ChooseSheet visible={choosing} rooms={directory?.rooms ?? []} busy={busy} problem={choosing ? problem : null} fix={fix}
      onClose={() => { dir.clear(); flow.close(); }} onContinue={choice => void choose(choice)} />
    <SenderScreen flow={flow} directory={directory} link={link} canTap={nfc.present} fix={fix} onClose={closeSender} />
    <ReceiverSheet flow={flow} carriers={nfc} directory={directory} link={link} act={dir.act} busy={busy} problem={problem} fix={fix} clear={dir.clear} />
    <WaitingInviteSheet ticket={directory?.invitations.find(row => row.token === sheets.waiting) ?? null} directory={directory} act={dir.act}
      busy={busy} problem={sheets.waiting ? problem : null} fix={fix} close={() => sheets.wait(null)} />
    <NewNeighborhoodSheet visible={sheets.creating} busy={busy} problem={sheets.creating ? problem : null} fix={fix}
      onClose={() => sheets.create(false)}
      create={async (name, byName) => { if (await dir.act((catalog, owner) => catalog.createManaged(owner, name, byName))) sheets.create(false); }} />
    <Dialog visible={!!confirm} title={copy.title} body={copy.body} confirm={copy.confirm} busy={busy}
      problem={confirm ? problem : null} onFix={fix} onCancel={confirmation.cancel} onConfirm={() => void confirmation.run()} />
  </>;
}

function NewNeighborhoodSheet({visible, busy, problem, fix, onClose, create}: {
  visible: boolean; busy: boolean; problem: Failure | null; fix(value: Failure): void; onClose(): void; create(name: string, byName: boolean): Promise<void>;
}) {
  // The form lives inside the sheet, so it starts empty each time the sheet opens.
  return <Sheet visible={visible} onClose={onClose} label="new neighborhood">
    <NewNeighborhoodForm busy={busy} problem={problem} fix={fix} onClose={onClose} create={create} />
  </Sheet>;
}

function NewNeighborhoodForm({busy, problem, fix, onClose, create}: {
  busy: boolean; problem: Failure | null; fix(value: Failure): void; onClose(): void; create(name: string, byName: boolean): Promise<void>;
}) {
  const {styles, colors} = useShellStyles(createStyles);
  const [name, setName] = useState('');
  const [byName, setByName] = useState(false);
  return <>
    <Text accessibilityRole="header" style={styles.sheetTitle}>New neighborhood</Text>
    <Text style={styles.label}>Neighborhood name</Text>
    <TextInput testID="neighbor-create-name" accessibilityLabel="Neighborhood name" placeholder="Neighborhood name" value={name} onChangeText={setName}
      maxLength={128} style={styles.field} placeholderTextColor={colors.muted} />
    <SwitchRow title="Join by name" detail={byName ? 'Connect with phones that carry the same neighborhood name.' : 'Share this neighborhood by invitation.'}
      value={byName} disabled={busy} onChange={setByName} />
    <Notice problem={problem} fix={fix} />
    <Button testID="neighbor-create-confirm" kind="primary" label={byName ? 'Join neighborhood' : 'Create neighborhood'} disabled={busy || !name.trim()}
      onPress={() => void create(name.trim(), byName)} />
    <Button kind="text" label="Cancel" onPress={onClose} />
  </>;
}

const createStyles = (c: ShellPalette, f: ShellFonts) => StyleSheet.create({
  body: {paddingHorizontal: 24, paddingTop: 12, paddingBottom: 40, gap: 12},
  helper: {fontFamily: f.body, color: c.muted, fontSize: 14, lineHeight: 20},
  sheetTitle: {fontFamily: f.strong, color: c.text, fontSize: 22},
  label: {fontFamily: f.medium, color: c.text, fontSize: 16},
  field: {minHeight: 49, paddingHorizontal: 12, borderWidth: 1, borderRadius: 10, borderColor: c.border, color: c.text, fontSize: 16, fontFamily: f.body},
});
