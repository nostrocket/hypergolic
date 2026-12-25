import type {CvmService} from '../cvm/cvm-service';
import {CvmReview,useCvmPresentation} from './CvmReview';
import type { ReviewSlot } from './review-slot';
import {PublicationReceiptSheet} from './PublicationReceiptSheet';
import {useApprovalPresentation} from './useApprovalPresentation';
import type { UploadService } from '../uploads/upload-service.ts';
import { UploadProvider } from './UploadContext';
import { UploadWorkspace, useUploadPresentation } from './UploadWorkspace';
import { useCallback, useEffect, useSyncExternalStore } from 'react';
import { AppState, StyleSheet, Text, View } from 'react-native';
import { ShellPressable as Pressable } from './ShellPressable';
import type { ApprovalItem, ApprovalService, ApprovalSnapshot } from '../security/approval-service.ts';
import { ApprovalSheet } from './ApprovalSheet';
import { NativeReview, useReviewOwner } from './NativeReview';
import { updateApprovalAppState } from './approval-lifecycle.ts';
import { ApprovalProvider } from './ApprovalContext';
import { Shell, type ShellProps } from './Shell';
import { useShellStyles, type ShellPalette, type ShellFonts } from './theme';

// Public fixture workspaces can use approval without the production slot.
const emptySubscribe = () => () => undefined;
const emptySlot = () => null;


type Props = Omit<ShellProps, 'pendingApprovals' | 'onBeforeClose' | 'reviewBanner'> & { service: ApprovalService; uploads?: UploadService; cvm?:CvmService; reviewSlot?: ReviewSlot; epoch: number };

/** A local key is reviewed once, by native code. Every other method keeps the shell's sheet. */
function SigningReview({item, service, workspace, identity, busy, blocked, mayApprove, approve}: Pick<Props, 'service' | 'workspace' | 'identity'> & {
  item: ApprovalItem | null; busy: boolean; blocked: boolean; mayApprove(id: string): boolean;
  approve: ReturnType<typeof useApprovalPresentation>['approve'];
}) {
  const owner = useReviewOwner(service, item), decidable = (id: string) => !busy && mayApprove(id);
  const names = {nappletTitle: workspace?.sessions.find(session => session.id === item?.origin.sessionId)?.title ?? 'Napplet',
    accountName: identity?.keyLabel || identity?.displayName};
  const decline = (id: string) => { if (decidable(id)) service.reject(id); };
  return <>
    <NativeReview {...names} item={owner === 'native' ? item : null} busy={busy} blocked={blocked} service={service}
      mayApprove={mayApprove} approve={approve} onDecline={decline}/>
    <ApprovalSheet {...names} item={owner === 'sheet' ? item : null} busy={busy} error={null}
      onApprove={(id, confirmedListId) => {
        const current = service.getSnapshot().current;
        if (mayApprove(id) && current?.id === id) approve(current, {confirmedListId});
      }}
      onReject={decline} onDismiss={id => { if (decidable(id)) service.dismiss(id); }}/>
  </>;
}

/** Joins trusted presentation to the native-authoritative queue without blocking the guest host. */
export function ApprovalWorkspace({ service, uploads, cvm, reviewSlot, epoch, workspace, footer, ...shell }: Props) {
  const subscribe = useCallback((listener: () => void) => service.subscribe(listener), [service]);
  const getSnapshot = useCallback(() => service.getSnapshot(), [service]);
  const snapshot = useSyncExternalStore(subscribe, getSnapshot);
  const {snapshot:cvmSnapshot,shown:cvmShown}=useCvmPresentation(cvm,reviewSlot);
  const uploadSnapshot = useUploadPresentation(uploads, epoch);
  const presentation = useApprovalPresentation(service, epoch, reviewSlot);
  const {shown, held, showReceipt, slot} = useReviewVisibility(reviewSlot, snapshot, presentation);
  const mayApprove = (id: string) => !reviewSlot || reviewSlot.owns('approval', id);
  useApprovalLifecycle(service, epoch, reviewSlot, snapshot.pending, Boolean(snapshot.sessionSigning));
  const homeIdleBlocked = [shell.homeIdleBlocked, slot, shown, snapshot.pending, presentation.busy,
    presentation.receipt, presentation.outcome, uploadSnapshot.current, uploadSnapshot.pending,
    uploadSnapshot.active.length, uploadSnapshot.outcomes.length].some(Boolean);
  const showWorkspaceActions = !shown && !uploadSnapshot.current && !shell.blocked;
  return <ApprovalProvider value={service}><UploadProvider value={uploads ?? null}>
    <Shell {...shell} homeIdleBlocked={homeIdleBlocked} blocked={Boolean(shell.blocked||cvmShown)} hostActivityBlocked={Boolean(shell.blocked)} workspace={workspace} pendingApprovals={new Set([...snapshot.pendingSessionIds, ...uploadSnapshot.pendingSessionIds,...cvmSnapshot.pendingSessionIds])}
      reviewBanner={showWorkspaceActions && !held && !cvmShown && <ApprovalResume snapshot={snapshot} service={service} />}
      footer={<>{showWorkspaceActions && footer}<UploadWorkspace service={uploads} snapshot={uploadSnapshot} workspace={workspace} blocked={Boolean(shown || shell.blocked)} mayReview={id => !reviewSlot || reviewSlot.owns('upload', id)} /></>}
      canCloseWithoutWarning={workspaceCloseGuard({service,presentation,showReceipt,uploads,cvmPending:cvmSnapshot.pendingSessionIds,workspace})}
      onBeforeClose={session => {service.close(session.id); uploads?.close(session.id); cvm?.close(session.id); reviewSlot?.close(session.id);}} />
    {cvm&&<CvmReview service={cvm} slot={reviewSlot} workspace={workspace}/> }
    <ApprovalResults snapshot={snapshot} presentation={presentation} shown={shown!==null} showReceipt={showReceipt}/>
    <SigningReview item={shown} service={service} workspace={workspace} identity={shell.identity} busy={held}
      blocked={Boolean(shell.blocked || cvmShown)} mayApprove={mayApprove} approve={presentation.approve}/>
  </UploadProvider></ApprovalProvider>;
}

function workspaceCloseGuard({service,presentation,showReceipt,uploads,cvmPending,workspace}: {
  service:ApprovalService;presentation:ReturnType<typeof useApprovalPresentation>;showReceipt:boolean;uploads?:UploadService;
  cvmPending:readonly string[];workspace:ShellProps['workspace'];
}) {
  return (id:string):boolean=>{
    if(cvmPending.includes(id)||service.hasCloseRisk(id)||(presentation.sessionId===id&&(presentation.busy||(showReceipt&&presentation.receipt)))||uploads?.hasCloseRisk(id))return false;
    const session=workspace?.sessions.find(item=>item.id===id);
    return !(session&&uploads?.recovery?.hasUnresolvedOutcome(session.publisher,session.appId));
  };
}

function useReviewVisibility(reviewSlot: ReviewSlot | undefined, snapshot: ApprovalSnapshot,
  presentation: ReturnType<typeof useApprovalPresentation>) {
  const slot = useSyncExternalStore(reviewSlot?.subscribe ?? emptySubscribe, reviewSlot?.getSnapshot ?? emptySlot);
  const held = presentation.busy && (!reviewSlot || slot?.lane === 'approval' && slot.item.id === presentation.id);
  // Returning from a signer must leave the native resume dialog above the workspace.
  const candidate = held && !snapshot.reviewPaused ? presentation.held : snapshot.current;
  const shown = candidate && (!reviewSlot || slot?.lane === 'approval' && slot.item.id === candidate.id) ? candidate : null;
  const showReceipt = !shown && (!reviewSlot || slot?.lane === 'approval' && slot.item.id === presentation.id);
  return {shown, held, showReceipt, slot};
}

function useApprovalLifecycle(service: ApprovalService, epoch: number, reviewSlot: ReviewSlot | undefined, pending: number, signing: boolean) {
  useEffect(() => {
    service.revisionChanged(epoch);
    const update = (state: typeof AppState.currentState) => {
      if (state !== 'active') reviewSlot?.setForeground(false);
      updateApprovalAppState(service, state);
      if (state === 'active') reviewSlot?.setForeground(true);
    };
    update(AppState.currentState);
    const subscription = AppState.addEventListener('change', update);
    return () => {subscription.remove(); reviewSlot?.setForeground(false);};
  }, [epoch, service, reviewSlot]);
  useEffect(() => {
    if (pending === 0 && !signing) return;
    const timer = setInterval(() => service.refresh(), pending ? 250 : 10_000);
    return () => clearInterval(timer);
  }, [service, pending, signing]);
}

/** The shell places manual resume above the guest viewport, including its keyboard. */
function ApprovalResume({snapshot,service}:{snapshot:ApprovalSnapshot;service:ApprovalService}) {
  const { styles } = useShellStyles(createStyles);
  if (!snapshot.reviewPaused || snapshot.waiting === 0) return null;
  const label = snapshot.waiting === 1 ? '1 request waiting. Review' : `${snapshot.waiting} requests waiting. Review`;
  return <View style={styles.resumeArea}><Pressable testID="approval-resume" accessibilityRole="button" onPress={() => service.resume()} style={styles.resume}><Text style={styles.resumeText}>{label}</Text></Pressable></View>;
}

function ApprovalResults({snapshot,presentation,shown,showReceipt}:{snapshot:ApprovalSnapshot;presentation:ReturnType<typeof useApprovalPresentation>;shown:boolean;showReceipt:boolean}){
  const { styles } = useShellStyles(createStyles);
 return <>
    {presentation.outcome && !presentation.receipt && !shown && presentation.sessionId === snapshot.focusedSessionId && <Pressable testID="approval-outcome" accessibilityRole="button" accessibilityLabel={`${presentation.outcome} Dismiss status`} onPress={presentation.dismissOutcome} style={styles.outcome}><Text accessibilityLiveRegion="polite" style={styles.outcomeText}>{presentation.outcome}</Text></Pressable>}
    {presentation.receipt&&showReceipt&&<PublicationReceiptSheet receipt={presentation.receipt} onDismiss={presentation.dismissReceipt}/>}
 </>;
}

const createStyles = (colors: ShellPalette, fonts: ShellFonts) => StyleSheet.create({
  resumeArea: { alignItems: 'center', paddingHorizontal: 12, paddingTop: 8, paddingBottom: 12 },
  resume: { minHeight: 52, borderRadius: 12, justifyContent: 'center', paddingHorizontal: 24, backgroundColor: colors.primary },
  resumeText: { fontFamily: fonts.strong, color: colors.onPrimary, fontSize: 16, },
  outcome: { position: 'absolute', left: 24, right: 24, bottom: 96, alignItems: 'center' },
  outcomeText: { fontFamily: fonts.body, color: colors.text, backgroundColor: colors.raised, borderColor: colors.border, borderWidth: 1, borderRadius: 16, paddingHorizontal: 16, paddingVertical: 12, fontSize: 15 },
});
