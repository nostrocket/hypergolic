import type {CvmService} from '../cvm/cvm-service';
import type { ReviewSlot } from './review-slot';
import { useSyncExternalStore, type ComponentType, type ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';
import { RecoveryScreen } from './RecoveryScreen';
import { SaveNotice } from './SaveNotice';
import { ShellModal as Modal } from './ShellModal';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import type { WorkspaceController } from '../storage/workspace-controller';
import type { ShellIdentity } from './Header';
import { Shell, type SettingsActions } from './Shell';
import { ApprovalWorkspace } from './ApprovalWorkspace';
import type { UploadService } from '../uploads/upload-service';
import type { ApprovalService } from '../security/approval-service';
import { useShellStyles, type ShellPalette } from './theme';

interface Props { identity: ShellIdentity; controller: WorkspaceController; blocked?: boolean; settingsComponent?: ComponentType<SettingsActions>; approvals?: ApprovalService; uploads?: UploadService; cvm?:CvmService; reviewSlot?: ReviewSlot; epoch: number; footer?: ReactNode }
export function WorkspaceEntry({ identity, controller, blocked, settingsComponent, approvals, uploads, cvm, reviewSlot, epoch, footer }: Props) {
  const { styles } = useShellStyles(createStyles);
  const state = useSyncExternalStore(controller.subscribe, controller.getSnapshot);
  const homeIdleBlocked = state.saving || state.error !== null;
  const getWorkspace = () => controller.getSnapshot().workspace;
  const saveNotice = <SaveNotice reason={state.unsaved} saving={state.saving} onRetry={controller.retry} />;
  const saved = state.unsaved ? 'workspace-unsaved' : 'workspace-saved';
  return <View style={styles.screen} collapsable={false} testID={state.saving ? 'workspace-saving' : saved}>
    {approvals ? <ApprovalWorkspace homeIdleBlocked={homeIdleBlocked} saveNotice={saveNotice} views={controller.views} service={approvals} uploads={uploads} cvm={cvm} reviewSlot={reviewSlot} epoch={epoch} identity={identity} footer={footer} blocked={blocked} settingsComponent={settingsComponent} workspace={state.workspace} getWorkspace={getWorkspace} onWorkspaceChange={controller.change} />
      : <Shell homeIdleBlocked={homeIdleBlocked} saveNotice={saveNotice} views={controller.views} identity={identity} footer={footer} blocked={blocked} settingsComponent={settingsComponent} workspace={state.workspace} getWorkspace={getWorkspace} onWorkspaceChange={controller.change} />}
    <Modal visible={state.error !== null} animationType="none" onRequestClose={() => undefined}>
      <SafeAreaProvider><RecoveryScreen heading="Your workspace has stopped"
        detail="Restart the app to reopen it from saved data." /></SafeAreaProvider>
    </Modal>
  </View>;
}
const createStyles = (colors: ShellPalette) => StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.background },
});
