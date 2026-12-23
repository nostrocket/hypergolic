import { reviewStyles } from './review-styles';
import {signingReviewText} from './review-text-page';
import {requestedAction, reviewContent, reviewNotes, reviewSubjects, type ReviewNote} from './review-notes';
import {newFollowListCopy} from './list-replacement-copy';
import {ReviewText} from './ReviewText';
import {ListConfirmation, ListReplacementReview} from './ListReplacementReview';
import {useReviewControl} from './useReviewControl';
import { ThumbAction } from './ThumbAction';
import { TrustedBand } from './TrustedBand';
import {OutboxReview} from './OutboxReview';
import { useRef, useState } from 'react';
import { AccessibilityInfo, ScrollView, StyleSheet, Text, View, useWindowDimensions, type ViewInstance } from 'react-native';
import { ShellModal as Modal } from './ShellModal';
import { ShellPressable as Pressable } from './ShellPressable';
import { formatNpub } from '../security/public-identity.ts';
import {snapshotEventId} from '../napplets/published-identity';
import { requiresListConfirmation, requiresNewFollowListConfirmation, type ApprovalItem } from '../security/approval-service.ts';
import { displayFontSize, useShellStyles, type ShellPalette, type ShellFonts } from './theme';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

export type ApprovalSheetProps = Readonly<{
  item: ApprovalItem | null;
  nappletTitle: string;
  /** The name the user knows this identity by, when there is one. */
  accountName?: string;
  busy: boolean;
  error: string | null;
  onApprove: (id: string, confirmedListId?: string) => void;
  onReject: (id: string) => void;
  onDismiss: (id: string) => void;
}>;

function SecondaryActions({busy, reject, rejectItem, dismiss}: {
  busy: boolean; reject: React.RefObject<ViewInstance | null>; rejectItem(): void; dismiss(): void;
}) {
  const {styles} = useShellStyles(createStyles);
  return <View style={styles.secondaryActions}>
      <Pressable ref={reject} testID="approval-sheet-reject" accessibilityRole="button" accessibilityHint="Reject this signing request."
        accessibilityState={{disabled: busy}} disabled={busy} onPress={rejectItem}
        style={({pressed}) => [styles.reject, styles.secondaryAction, (pressed || busy) && styles.pressed]}>
        <Text style={styles.rejectText}>Decline</Text>
      </Pressable>
      <Pressable testID="approval-sheet-dismiss" accessibilityRole="button" accessibilityLabel="Decline and pause reviews" accessibilityHint="Reject this request and pause the remaining reviews until you resume them."
        accessibilityState={{disabled: busy}} disabled={busy} onPress={dismiss}
        style={({pressed}) => [styles.dismiss, styles.secondaryAction, (pressed || busy) && styles.pressed]}>
        <Text style={styles.dismissText}>Decline and pause reviews</Text>
      </Pressable>
  </View>;
}

function PublicationRoute({item}: {item: ApprovalItem}) {
  const {styles} = useShellStyles(createStyles);
  return item.outbox ? <OutboxReview plan={item.outbox}/> : <View style={styles.record}>
    <Text style={styles.label}>{item.recommendationExcludedRelays ? 'Publish to reachable relays' : 'Publish to'}</Text>
    <Text testID="approval-sheet-destinations" selectable style={styles.destination}>{item.event.destinations.join('\n')}</Text>
  </View>;
}

function Note({note, testID}: {note: ReviewNote; testID?: string}) {
  const {styles} = useShellStyles(createStyles);
  return <View style={styles.note}>
    {note.label !== '' && <Text style={styles.label}>{note.label}</Text>}
    <ReviewText testID={testID} style={note.exact ? styles.mono : styles.content} text={note.text}/>
  </View>;
}

function EventReview({item, busy, confirmed, onConfirm}: {
  item: ApprovalItem; busy: boolean; confirmed: boolean; onConfirm(): void;
}) {
  const {styles} = useShellStyles(createStyles);
  const content = reviewContent(item);
  return <View style={styles.record}>
    {item.replacement && <ListReplacementReview replacement={item.replacement} confirmed={confirmed} busy={busy} onChange={onConfirm}/>}
    {[...reviewNotes(item), ...reviewSubjects(item)].map(note => <Note key={note.label + note.text} note={note}/>)}
    {requiresNewFollowListConfirmation(item) && <ListConfirmation {...newFollowListCopy} testID="confirm-new-follow-list" confirmed={confirmed} busy={busy} onChange={onConfirm}/>}
    {content && <Note note={content} testID="approval-sheet-content"/>}
  </View>;
}

const localTime = (seconds: number) => new Date(seconds * 1000).toLocaleString(undefined,
  {year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit'});

/** A confirmation covers only the comparison it was given for. */
function useListConfirmation(item: ApprovalItem) {
  const [confirmedChange, setConfirmedChange] = useState<unknown>(null);
  const comparison = item.replacement?.status === 'compared' ? item.replacement.change : item.replacement?.status ?? item.id;
  const confirmed = confirmedChange === comparison;
  return {confirmed, toggle: () => setConfirmedChange(confirmed ? null : comparison),
    outstanding: item.replacement?.status === 'checking' || requiresListConfirmation(item) && !confirmed};
}

function ExactEvent({item, busy}: {item: ApprovalItem; busy: boolean}) {
  const {styles} = useShellStyles(createStyles);
  const [details, setDetails] = useState(false);
  return <>
    <Pressable testID="approval-sheet-details" accessibilityRole="button" accessibilityState={{ expanded: details, disabled: busy }} disabled={busy} onPress={() => setDetails(value => !value)} style={({ pressed }) => [styles.details, pressed && styles.pressed]}>
      <Text style={styles.detailsText}>{details ? 'Hide exact event' : 'Show exact event'}</Text>
    </Pressable>
    {details && <ReviewText format="json" style={styles.json} text={JSON.stringify({ event: item.event.event, hash: item.event.hash }, null, 2)}/>}
  </>;
}

function Review({ item, nappletTitle, accountName, busy, error, onApprove, onReject, onDismiss }: Omit<ApprovalSheetProps, 'item'> & { item: ApprovalItem }) {
  const { styles } = useShellStyles(createStyles);
  const control = useReviewControl(item.id);
  const reject = useRef<ViewInstance>(null);
  const insets = useSafeAreaInsets();
  const { width, height, fontScale } = useWindowDimensions();
  const wideFooter = width > height && fontScale <= 1.4;
  const scrollActions = height < 480 && fontScale > 1.4;
  const publisherNpub = formatNpub(item.origin.publisher);
  const manifestEventId = snapshotEventId(item.origin.appId);
  const confirmation = useListConfirmation(item);
  const approveDisabled = busy || !control.ready || confirmation.outstanding;
  const decline = () => { if (!busy) onReject(item.id); };
  const dismiss = () => { if (!busy) onDismiss(item.id); };
  const actions = <View style={[styles.actions, wideFooter && styles.actionsLandscape]}>
    <SecondaryActions busy={busy} reject={reject} rejectItem={decline} dismiss={dismiss}/>
    <ThumbAction testID="approval-sheet-approve" label={busy ? 'Signing and publishing…' : 'Continue to signer'}
      accessibilityLabel="Continue to signer" disabled={approveDisabled}
      style={wideFooter ? styles.actionLandscape : undefined}
      onPress={() => onApprove(item.id, confirmation.confirmed ? item.id : undefined)} />
  </View>;
  return <Modal visible transparent animationType="none" onRequestClose={decline} onShow={() => {
    control.onShow();
    reject.current?.focus();
    if (reject.current) AccessibilityInfo.sendAccessibilityEvent(reject.current, 'focus');
  }}>
    <View style={[styles.backdrop, {paddingLeft: insets.left, paddingRight: insets.right}]}>
      <View testID="approval-sheet" accessibilityViewIsModal style={[styles.sheet, { paddingBottom: Math.max(16, insets.bottom) }]}>
        <TrustedBand label="Signing request" />
        <ScrollView contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled">
          <View style={styles.heading}>
            <Text accessibilityRole="header" style={[styles.title, {fontSize: displayFontSize(30, fontScale)}]}>{requestedAction(item)}</Text>
            <Text style={styles.requester}>Requested by <Text style={styles.source}>{signingReviewText(nappletTitle)}</Text></Text>
          </View>
          <View style={styles.route}>
            <Text style={styles.label}>Signing as</Text>
            {accountName && <Text testID="approval-sheet-account" style={styles.source}>{signingReviewText(accountName)}</Text>}
            <Text testID="approval-sheet-identity" selectable style={styles.mono}>{formatNpub(item.event.selectedPubkey)}</Text>
          </View>
          <EventReview item={item} busy={busy} confirmed={confirmation.confirmed} onConfirm={confirmation.toggle}/>
          <PublicationRoute item={item}/>
          <View style={styles.divider} />
          <Text style={styles.metadata}>Dated {localTime(item.event.event.created_at)}</Text>
          <Text style={styles.metadata}>Event kind {item.event.event.kind} · {item.event.event.tags.length} {item.event.event.tags.length === 1 ? 'tag' : 'tags'}</Text>
          {manifestEventId && <><Text style={styles.label}>Snapshot (kind 5129)</Text><Text selectable style={styles.mono}>{manifestEventId}</Text></>}
          <Text style={styles.label}>Napplet publisher</Text>
          <Text testID="approval-sheet-publisher" selectable style={styles.mono}>{item.origin.publisher}{'\n'}{publisherNpub}</Text>
          <ExactEvent item={item} busy={busy}/>
          {error && <Text accessibilityLiveRegion="polite" style={styles.error}>{error}</Text>}
          {scrollActions && actions}
        </ScrollView>
        {!scrollActions && actions}
      </View>
    </View>
  </Modal>;
}

/** Trusted presentation only; approval authority, signing, and publication remain outside this sheet. */
export function ApprovalSheet(props: ApprovalSheetProps) {
  return props.item === null ? null : <Review key={props.item.id} {...props} item={props.item} />;
}

const createStyles = (colors: ShellPalette, fonts: ShellFonts) => StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: colors.shade, justifyContent: 'flex-end' },
  sheet: reviewStyles(colors, fonts).sheet,
  scroll: { gap: 14, paddingHorizontal: 20, paddingVertical: 16 },
  heading: { gap: 5 },
  requester: { fontFamily: fonts.body, fontSize: 16, color: colors.muted },
  source: { fontFamily: fonts.strong, color: colors.text, fontSize: 16 },
  route: { backgroundColor: colors.raised, padding: 14, gap: 6, borderRadius: 12, borderWidth: 1, borderColor: colors.border },
  metadata: { fontFamily: fonts.body, color: colors.muted, fontSize: 14 },
  title: { fontFamily: fonts.strong, color: colors.text, fontSize: 30, letterSpacing: 0.2 },
  content: { fontFamily: fonts.body, color: colors.text, fontSize: 17, lineHeight: 25 },
  record: { gap: 8 },
  note: { gap: 3 },
  divider: { height: 1, backgroundColor: colors.border, marginVertical: 2 },
  label: { fontFamily: fonts.medium, color: colors.muted, fontSize: 15 },
  mono: { fontFamily: fonts.mono, color: colors.text, fontSize: 13, lineHeight: 20 },
  destination: { fontFamily: fonts.mono, color: colors.text, fontSize: 13, lineHeight: 20 },
  details: { alignSelf: 'flex-start', minHeight: 44, justifyContent: 'center', marginTop: 8 },
  detailsText: { fontFamily: fonts.strong, color: colors.accent, fontSize: 14, },
  json: { fontFamily: fonts.mono, color: colors.muted, fontSize: 12, lineHeight: 18 },
  error: { fontFamily: fonts.body, color: colors.accessRequiredUnavailable, fontSize: 16, lineHeight: 24 },
  secondaryActions: { flexGrow: 1, flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  secondaryAction: { flex: 1, minWidth: 96 },
  actions: { gap: 6, paddingHorizontal: 20, paddingTop: 12, borderTopWidth: 1, borderColor: colors.border },
  actionsLandscape: { flexDirection: 'row', paddingVertical: 8 },
  actionLandscape: { flex: 1 },
  reject: { minHeight: 50, alignItems: 'center', justifyContent: 'center', borderRadius: 12, borderWidth: 1, borderColor: colors.border, padding: 12 },
  rejectText: { fontFamily: fonts.strong, color: colors.text, fontSize: 14, },
  dismiss: { minHeight: 48, alignItems: 'center', justifyContent: 'center', padding: 12 },
  dismissText: { fontFamily: fonts.strong, color: colors.muted, fontSize: 14 },
  pressed: { opacity: 0.65 },
});
