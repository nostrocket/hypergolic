import { useCallback, useEffect, useRef, useState, type JSX } from 'react';
import { ActivityIndicator, Platform, Text, View } from 'react-native';
import { SettingsForm } from './SettingsForm';
import { deviceAuthenticationAdvice } from './device-authentication-copy';
import type { IdentitySettingsActions } from '../security/native-identity-actions';
import type { EncryptedBackupDelivery } from '../security/native-vault-contract';
import type { IdentitySession } from '../security/identity-transition';
import { useShellStyles, type ShellPalette, type ShellFonts } from './theme';

type ActionProps = Readonly<{ title: string; testID: string; onPress: () => void; subdued?: boolean }>;
type BackupProps = Readonly<{
  actions: IdentitySettingsActions;
  session: IdentitySession;
  npub: string;
  reviewing: boolean;
  onReview: () => void;
  onClose: () => void;
  Action: (props: ActionProps) => JSX.Element;
}>;

const delivered: Record<EncryptedBackupDelivery, string> = {
  save: 'Backup file saved.', share: 'Backup shared.', copy: 'Backup copied. Paste it somewhere you keep.',
};

type Progress = Readonly<{ busy: boolean; ready: boolean; shown: boolean; problem: string; notice: string }>;
const idle: Progress = { busy: false, ready: false, shown: false, problem: '', notice: '' };

/** Runs one step at a time. A result that arrives after the review closed changes nothing. */
function useBackupSteps({ actions, session, onClose }: Pick<BackupProps, 'actions' | 'session' | 'onClose'>) {
  const [progress, setProgress] = useState(idle);
  const generation = useRef(0);
  useEffect(() => () => {
    generation.current += 1;
    try { actions.cancelBackup(); } catch { /* Parent Settings cleanup also ends native authority. */ }
  }, [actions, session]);
  const close = useCallback(() => {
    generation.current += 1;
    try { actions.cancelBackup(); } catch { /* Always end the native Settings session. */ }
    try { actions.endSettings(); } catch { /* The local epoch is already revoked. */ }
    setProgress(idle); onClose();
  }, [actions, onClose]);
  const step = (failure: string, work: (live: () => boolean) => Promise<Partial<Progress>>) => {
    if (progress.busy) return;
    const request = ++generation.current;
    const live = () => generation.current === request;
    const finish = (change: Partial<Progress>) => { if (live()) setProgress(current => ({ ...current, ...change, busy: false })); };
    setProgress(current => ({ ...current, busy: true, problem: '', notice: '' }));
    void work(live).then(finish, () => finish({ problem: failure }));
  };
  const create = (kind: 'encrypted' | 'raw') => step('Backup was not completed. Your identity is unchanged.', async live => {
    if (!await actions.confirmDevice('backup')) throw new Error('Not confirmed');
    if (!live()) return {};
    const selectedPubkey = session.vault.selectedPubkey, context = { selectedPubkey, revision: session.vault.revision };
    await actions.beginSettings(context);
    if (!live()) return {};
    if (kind === 'encrypted') return { ready: await actions.createEncryptedBackup({ pubkey: selectedPubkey, ...context }) };
    await actions.showBackup({ pubkey: selectedPubkey, ...context });
    try { actions.endSettings(); } catch { /* Closing the review ends it again. */ }
    return { shown: true };
  });
  const deliver = (method: EncryptedBackupDelivery) =>
    step('That did not work. Your encrypted backup is still ready, so try again or choose another way.', async () =>
      await actions.deliverEncryptedBackup(method) ? { notice: delivered[method] } : {});
  return { progress, create, deliver, close };
}

function Feedback({ progress }: { progress: Progress }) {
  const { styles, colors } = useShellStyles(createStyles);
  return <>
    {progress.notice !== '' && <Text testID="identity-backup-delivered" accessibilityLiveRegion="polite" style={styles.strong}>{progress.notice}</Text>}
    {progress.problem !== '' && <Text testID="identity-backup-error" accessibilityLiveRegion="polite" style={styles.detail}>{progress.problem}</Text>}
    {progress.busy && <ActivityIndicator color={colors.accent} />}
  </>;
}

function useBackupAvailable(actions: IdentitySettingsActions) {
  const [available, setAvailable] = useState<boolean | null>(null);
  useEffect(() => {
    let mounted = true;
    void actions.isBackupAvailable().then(value => { if (mounted) setAvailable(value); });
    return () => { mounted = false; };
  }, [actions]);
  return available;
}

function BackupOffer({ actions, onReview, Action }: Pick<BackupProps, 'actions' | 'onReview' | 'Action'>) {
  const { styles } = useShellStyles(createStyles);
  const available = useBackupAvailable(actions);
  return <View style={styles.group}>
    <Text accessibilityRole="header" style={styles.title}>Identity backup</Text>
    <Text style={styles.detail}>Keep a backup under your control. Hypergolic does not send your private key to cloud storage.</Text>
    {available === true ? <Action title="Back up selected identity" testID="identity-backup-start" onPress={onReview} subdued />
      : <Text testID="identity-backup-unavailable" style={styles.detail}>{available === null ? 'Checking device authentication…' : deviceAuthenticationAdvice('back up an identity')}</Text>}
  </View>;
}

/** A trusted-shell review. Native code owns every key, password and encrypted backup. */
function BackupReview({ npub, Action, ...owner }: Pick<BackupProps, 'actions' | 'session' | 'npub' | 'onClose' | 'Action'>) {
  const { styles } = useShellStyles(createStyles);
  const { progress, create, deliver, close } = useBackupSteps(owner);
  const available = useBackupAvailable(owner.actions);
  // Home opens this review directly, so it has to explain a missing screen lock too.
  if (available === false) return <SettingsForm>
    <Text accessibilityRole="header" style={styles.title}>Back up identity</Text>
    <Text testID="identity-backup-unavailable" style={styles.detail}>{deviceAuthenticationAdvice('back up an identity')}</Text>
    <Action title="Cancel" testID="identity-backup-cancel" onPress={close} subdued />
  </SettingsForm>;
  if (progress.shown) return <SettingsForm action={{label: 'I wrote it down', testID: 'identity-backup-written',
    onPress: () => { owner.actions.confirmWrittenBackup(); close(); }}}>
    <Text accessibilityRole="header" style={styles.title}>Did you write down the private key?</Text>
    <Text style={styles.detail}>You need it to restore this identity if you lose this device. Hypergolic cannot recover it for you.</Text>
    <Action title="Not yet" testID="identity-backup-not-written" onPress={close} subdued />
  </SettingsForm>;
  if (progress.ready) return <SettingsForm action={progress.busy ? undefined : {label: 'Save file', testID: 'identity-backup-save', onPress: () => deliver('save')}}>
    <Text accessibilityRole="header" style={styles.title}>Encrypted backup ready</Text>
    <Text style={styles.detail}>To restore this identity you need both this backup and its password. Keep them in different places.</Text>
    <Text style={styles.detail}>Do not post the backup publicly. Anyone who has it can keep guessing the password.</Text>
    <Feedback progress={progress} />
    <Action title="Share" testID="identity-backup-share" onPress={() => deliver('share')} subdued />
    <Action title="Copy text" testID="identity-backup-copy" onPress={() => deliver('copy')} subdued />
    <Action title="Done" testID="identity-backup-done" onPress={close} subdued />
  </SettingsForm>;
  return <SettingsForm action={progress.busy ? undefined : {label: 'Create encrypted backup', testID: 'identity-backup-encrypt', onPress: () => create('encrypted')}}>
    <Text accessibilityRole="header" style={styles.title}>{progress.busy ? 'Confirm on your device' : 'Back up identity'}</Text>
    <Text selectable testID="identity-backup-npub" style={styles.npub}>{npub}</Text>
    <Text style={styles.detail}>An encrypted backup is locked with a password you choose. You can save it as a file, share it or copy it. A forgotten password cannot be recovered.</Text>
    <Feedback progress={progress} />
    {!progress.busy && <View style={styles.group}>
      <Text accessibilityRole="header" style={styles.strong}>Advanced</Text>
      <Text style={styles.detail}>Show the private key itself, to write down. Anyone who sees it controls this identity.</Text>
      {Platform.OS === 'ios' && <Text testID="identity-backup-ios-capture-warning" style={styles.detail}>iOS cannot prevent screenshots. The key hides while recording or leaving the app.</Text>}
      <Action title="Show private key" testID="identity-backup-confirm" onPress={() => create('raw')} subdued />
    </View>}
    <Action title="Cancel" testID="identity-backup-cancel" onPress={close} subdued />
  </SettingsForm>;
}

export function IdentityBackup({ reviewing, onReview, ...review }: BackupProps) {
  return reviewing ? <BackupReview {...review} /> : <BackupOffer actions={review.actions} onReview={onReview} Action={review.Action} />;
}

const createStyles = (colors: ShellPalette, fonts: ShellFonts) => ({
  group: { gap: 10, padding: 16, backgroundColor: colors.surface, borderRadius: 16 },
  title: { fontSize: 22, fontFamily: fonts.strong, color: colors.text },
  strong: { color: colors.text, fontFamily: fonts.strong, fontSize: 16, lineHeight: 24 },
  detail: { color: colors.muted, fontFamily: fonts.body, fontSize: 16, lineHeight: 24 },
  npub: { color: colors.text, fontSize: 13, lineHeight: 22, fontFamily: fonts.mono },
});
