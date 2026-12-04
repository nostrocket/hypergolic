import {useEffect, useState} from 'react';
import {BackHandler, ScrollView, StyleSheet, Text, TextInput, View} from 'react-native';
import {neighborLink} from '../neighbor/native';
import {useIdentityOwner} from './IdentityOwnerContext';
import {nearbyInviteCarriers as carriers} from './nearby-invite-carriers';
import {openConnection, runSystemFix} from './nearby-link';
import {backPage, forgetBody, hubPage, leaveBody, livePage, phoneName, turnOffBody, type Failure, type Page} from './nearby-model';
import {ConnectPage, SearchPage} from './NearbyConnect';
import {ChooseSheet, IntroSheet, ReceiverSheet, SenderScreen, WaitingInviteSheet} from './NearbyInvite';
import {HubPage, NeighborhoodPage, PhonePage, UpdatesPage} from './NearbyPages';
import {Button, Dialog, Notice, Sheet, SwitchRow} from './NearbyUi';
import {SettingsRoomHeader} from './SettingsRoom';
import {useShellStyles, type ShellFonts, type ShellPalette} from './theme';
import {useEncounterInvite} from './useEncounterInvite';
import {useNearbyDirectory} from './useNearbyDirectory';
import {useNearbyLink} from './useNearbyLink';

type Confirm = {kind: 'leave'; channelKey: string} | {kind: 'forget'; peerKey: string} | {kind: 'off'};

function useBackPage(page: Page, back: () => void) {
  useEffect(() => {
    if (page.name === 'hub') return;
    // Android back steps out of a Nearby page before it leaves the room.
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => { back(); return true; });
    return () => subscription.remove();
  }, [page, back]);
}

export function NeighborSettings({onBack}: {onBack(): void}) {
  const {transition} = useIdentityOwner();
  const {styles} = useShellStyles(createStyles);
  const dir = useNearbyDirectory(transition);
  const {link} = useNearbyLink();
  const [page, setPage] = useState<Page>(hubPage);
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  const [creating, setCreating] = useState(false);
  const [waiting, setWaiting] = useState<string | null>(null);
  const [nfc] = useState(() => ({read: carriers.canReadTag(), present: carriers.canPresentTag()}));
  const flow = useEncounterInvite(dir.owner, () => openConnection(transition, 'bluetooth'));
  const {directory, usage, busy, problem} = {...dir.state};
  const shown = livePage(page, directory);
  const supported = {'older-android': 'Nearby needs Android 12 or later.', 'no-radio': 'This phone has no Bluetooth Low Energy radio.',
    unavailable: 'Nearby is not available on this phone.', available: null}[neighborLink.proximity()] ?? null;

  function go(next: Page) { dir.clear(); setPage(next); }
  const back = () => go(backPage(page));
  useBackPage(page, back);

  /** One handler for every fix button. Retry repeats the directory write if that failed, otherwise the invite step. */
  function fix(value: Failure) {
    if (value.fix === 'settings' || value.fix === 'bluetooth') runSystemFix(value.fix);
    else if (value.fix === 'retry') { if (problem) dir.again(); else flow.again(); }
    else if (value.fix === 'qr') flow.showQr();
    else if (value.fix === 'scan') { void neighborLink.close().catch(() => {}); flow.intro(); }
    else if (flow.screen.kind === 'sender') void flow.issue(flow.screen.channelKey);
  }
  function closeSender() {
    // Leaving before the invitation was delivered also stops waiting for a phone.
    const delivered = flow.status?.role === 'sender' && flow.status.phase === 'consumed';
    if (!delivered && link && link.phase !== 'idle') void neighborLink.close().catch(() => {});
    flow.close();
  }
  async function confirmed() {
    if (!confirm) return;
    const done = confirm.kind === 'off' ? await dir.act((catalog, owner) => catalog.setNearbyEnabled(owner, false))
      : confirm.kind === 'leave' ? await dir.act((catalog, owner) => catalog.leaveManaged(owner, confirm.channelKey))
        : await dir.act(async (catalog, owner) => {
          const phone = directory?.peers.find(row => row.peerKey === confirm.peerKey);
          if (phone?.session) await neighborLink.closeSession(phone.session);
          owner.assertActive();
          await catalog.forgetPeer(owner, confirm.peerKey);
        });
    if (done) { setConfirm(null); if (confirm.kind !== 'off') setPage(hubPage); }
  }
  const cancelConfirm = () => { dir.clear(); setConfirm(null); };

  const room = shown.name === 'neighborhood' ? directory?.rooms.find(row => row.channelKey === shown.channelKey) : undefined;
  const phone = shown.name === 'phone' ? directory?.peers.find(row => row.peerKey === shown.peerKey) : undefined;
  const title = shown.name === 'neighborhood' ? room?.name ?? 'Neighborhood' : shown.name === 'phone' && phone ? phoneName(phone)
    : shown.name === 'connect' ? 'How phones connect' : shown.name === 'updates' ? 'Napplet updates'
      : shown.name === 'search' ? (shown.mode === 'fips' ? 'FIPS over Bluetooth' : 'Direct Bluetooth') : 'Nearby';
  const confirmCopy = confirm?.kind === 'leave'
    ? {title: `Leave ${directory?.rooms.find(row => row.channelKey === confirm.channelKey)?.name ?? 'neighborhood'}?`,
      body: leaveBody(usage?.[confirm.channelKey]), confirm: 'Leave and delete'}
    : confirm?.kind === 'forget'
      ? {title: `Forget ${phone ? phoneName(phone) : 'this phone'}?`, body: forgetBody, confirm: 'Forget phone'}
      : {title: 'Turn off Nearby?', body: turnOffBody, confirm: 'Turn off and delete'};
  const waitingTicket = directory?.invitations.find(row => row.token === waiting) ?? null;

  return <>
    <SettingsRoomHeader title={title} onBack={shown.name === 'hub' ? onBack : back} />
    <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
      {!directory ? (problem ? <Notice problem={problem} fix={fix} /> : <Text style={styles.helper}>Loading…</Text>) : <>
        {shown.name === 'hub' && <HubPage directory={directory} link={link} supported={supported} nearbyEnabled={directory.nearbyEnabled}
          open={{room: channelKey => go({name: 'neighborhood', channelKey}), phone: peerKey => go({name: 'phone', peerKey}),
            connect: () => go({name: 'connect'}), updates: () => go({name: 'updates'})}}
          invite={() => flow.start()} join={flow.intro} create={() => { dir.clear(); setCreating(true); }}
          waiting={setWaiting} turnOn={() => void dir.act((catalog, owner) => catalog.setNearbyEnabled(owner, true))}
          turnOff={() => { dir.clear(); setConfirm({kind: 'off'}); }} />}
        {shown.name === 'neighborhood' && room && <NeighborhoodPage room={room} directory={directory} usage={usage} act={dir.act} busy={busy}
          problem={confirm ? null : problem} fix={fix} invite={() => flow.start(room.channelKey)}
          leave={() => { dir.clear(); setConfirm({kind: 'leave', channelKey: room.channelKey}); }} />}
        {shown.name === 'phone' && phone && <PhonePage phone={phone} act={dir.act} busy={busy} problem={confirm ? null : problem} fix={fix}
          forget={() => { dir.clear(); setConfirm({kind: 'forget', peerKey: phone.peerKey}); }} />}
        {shown.name === 'connect' && <ConnectPage directory={directory} link={link} fips={neighborLink.supportsFips()}
          open={mode => go({name: 'search', mode})} />}
        {shown.name === 'search' && <SearchPage key={shown.mode} mode={shown.mode} transition={transition} directory={directory} link={link} />}
        {shown.name === 'updates' && <UpdatesPage directory={directory} act={dir.act} busy={busy} problem={problem} fix={fix} />}
      </>}
    </ScrollView>

    <ChooseSheet visible={flow.screen.kind === 'choose'} rooms={directory?.rooms ?? []} busy={busy} problem={flow.screen.kind === 'choose' ? problem : null}
      fix={fix} onClose={() => { dir.clear(); flow.close(); }}
      onContinue={async choice => {
        if ('channelKey' in choice) { void flow.issue(choice.channelKey); return; }
        const channelKey = await dir.create(choice.name, false);
        if (channelKey) void flow.issue(channelKey);
      }} />
    <SenderScreen flow={flow} directory={directory} link={link} canTap={nfc.present} fix={fix} onClose={closeSender} />
    <IntroSheet flow={flow} carriers={nfc} fix={fix} />
    <ReceiverSheet flow={flow} directory={directory} link={link} act={dir.act} busy={busy} problem={problem} fix={fix} />
    <WaitingInviteSheet ticket={waitingTicket} directory={directory} act={dir.act} busy={busy} problem={problem} fix={fix}
      close={() => { dir.clear(); setWaiting(null); }} />
    <NewNeighborhoodSheet visible={creating} busy={busy} problem={creating ? problem : null} fix={fix}
      onClose={() => { dir.clear(); setCreating(false); }}
      create={async (name, byName) => { if (await dir.act((catalog, owner) => catalog.createManaged(owner, name, byName))) setCreating(false); }} />
    <Dialog visible={!!confirm} title={confirmCopy.title} body={confirmCopy.body} confirm={confirmCopy.confirm} busy={busy}
      problem={confirm ? problem : null} onFix={fix} onCancel={cancelConfirm} onConfirm={() => void confirmed()} />
  </>;
}

function NewNeighborhoodSheet({visible, busy, problem, fix, onClose, create}: {
  visible: boolean; busy: boolean; problem: Failure | null; fix(value: Failure): void; onClose(): void; create(name: string, byName: boolean): Promise<void>;
}) {
  const {styles, colors} = useShellStyles(createStyles);
  const [name, setName] = useState('');
  const [byName, setByName] = useState(false);
  useEffect(() => { if (!visible) { setName(''); setByName(false); } }, [visible]);
  return <Sheet visible={visible} onClose={onClose} label="new neighborhood">
    <Text accessibilityRole="header" style={styles.sheetTitle}>New neighborhood</Text>
    <TextInput testID="neighbor-create-name" accessibilityLabel="Neighborhood name" placeholder="Neighborhood name" value={name} onChangeText={setName}
      maxLength={128} autoFocus style={styles.field} placeholderTextColor={colors.muted} />
    <SwitchRow title="Join by name" detail={byName ? 'Connect with phones that carry the same neighborhood name.' : 'Share this neighborhood by invitation.'}
      value={byName} disabled={busy} onChange={setByName} />
    <Notice problem={problem} fix={fix} />
    <Button testID="neighbor-create-confirm" kind="primary" label={byName ? 'Join neighborhood' : 'Create neighborhood'} disabled={busy || !name.trim()}
      onPress={() => void create(name.trim(), byName)} />
    <Button kind="text" label="Cancel" onPress={onClose} />
  </Sheet>;
}

const createStyles = (c: ShellPalette, f: ShellFonts) => StyleSheet.create({
  body: {paddingHorizontal: 24, paddingTop: 12, paddingBottom: 40, gap: 12},
  helper: {fontFamily: f.body, color: c.muted, fontSize: 14, lineHeight: 20},
  sheetTitle: {fontFamily: f.strong, color: c.text, fontSize: 22},
  field: {minHeight: 49, paddingHorizontal: 12, borderWidth: 1, borderRadius: 5, borderColor: c.border, color: c.text, fontSize: 16, fontFamily: f.body},
});
