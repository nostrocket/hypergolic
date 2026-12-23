import { reviewStyles } from './review-styles';
import {signingReviewText} from './review-text-page';
import {eventAction, eventSubjects, hasOwnContent} from '../security/event-summary.ts';
import {ReviewText} from './ReviewText';
import {ListConfirmation, ListReplacementReview} from './ListReplacementReview';
import {useReviewControl} from './useReviewControl';
import { ThumbAction } from './ThumbAction';
import { publicProfileRows } from './public-profile-review';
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

function commonAction(common:NonNullable<ApprovalItem['common']>):string{
  const request=common.request;
  if(request.type==='common.follow')return 'Follow people';
  if(request.type==='common.unfollow')return 'Unfollow people';
  if(request.type==='common.react')return eventAction(common.publication!.event.event);
  return request.target.type==='event'?'Report event':'Report account';
}

function commonTargets(common:NonNullable<ApprovalItem['common']>):string{
  const request=common.request;
  if(request.type==='common.follow'||request.type==='common.unfollow')return [...new Set(request.pubkeys)].join('\n');
  const rows:string[]=[];
  if(request.type==='common.react')rows.push('Event: '+request.targetEventId);
  else if(request.target.type==='pubkey')rows.push('Public key: '+request.target.pubkey);
  else rows.push('Event: '+request.target.id);
  if(common.target)rows.push('Author: '+common.target.pubkey);
  return rows.join('\n');
}

function requestedAction(item: ApprovalItem): string {
  if (item.bookmarks?.members) {
    const list = item.bookmarks.members.kind === 10000 ? 'mute list' : item.bookmarks.members.kind === 30000 ? 'follow set' : 'starter pack';
    return item.bookmarks.action === 'add' ? 'Add public keys to ' + list : 'Remove public keys from ' + list;
  }
  if (item.bookmarks) return item.bookmarks.action === 'add' ? 'Save private bookmarks' : 'Remove private bookmarks';
  if (item.recommendation) return item.recommendationAction==='remove' ? 'Remove recommendations' : 'Recommend publicly';
  if (item.appData) {
    const body = item.appData.record.body;
    if (body.deleted) return 'Unpublish public record';
    return body.previous ? 'Update public record' : 'Publish public record';
  }
  return item.common ? commonAction(item.common) : eventAction(item.event.event);
}

function AppDataRecordReview({record, content}: {record: NonNullable<ApprovalItem['appData']>['record']; content: string}) {
  const { styles } = useShellStyles(createStyles);
  return <View testID="app-data-approval-record" style={styles.record}>
    <Text style={styles.label}>Record title</Text><Text selectable style={styles.value}>{signingReviewText(record.body.title)}</Text>
    <Text style={styles.value}>{record.body.deleted
      ? 'This publishes a public deletion marker. Older copies and linked files may remain available.'
      : 'Anyone may read and copy this record, including its links.'}</Text>
    <Text style={styles.label}>Record format</Text><Text selectable style={styles.mono}>{signingReviewText(record.body.schema)} · version {record.body.version}</Text>
    <Text style={styles.label}>Collection / record ID</Text><Text selectable style={styles.mono}>{signingReviewText(record.collection)} / {signingReviewText(record.id)}</Text>
    <Text style={styles.value}>{new TextEncoder().encode(content).byteLength} bytes · All listed relays must accept this change.</Text>
    <Text style={styles.label}>Exact record content</Text>
  </View>;
}

function NewFollowListConsent(props: {confirmed: boolean; busy: boolean; onChange(): void}) {
  return <ListConfirmation {...props} testID="confirm-new-follow-list" title="Create a new follow list?"
    detail="Your configured relays returned no follow list. Publishing this list may replace an existing one held by other relays."
    label="Create a list using only the accounts shown here"/>;
}

function RecommendationDetails({item}: {item: ApprovalItem}) {
  const {styles} = useShellStyles(createStyles);
  const action = item.recommendationAction === 'remove' ? 'Remove from your public recommendations' : 'Add to your public recommendations';
  const relays = item.recommendationExcludedRelays;
  const destination = relays ? 'the reachable Network relays for this request only.' : 'the selected Network relays.';
  return (
    <>
      <Text style={styles.value}>{action} on {destination}</Text>
      <Text selectable style={styles.mono}>{signingReviewText(item.recommendation ?? '')}</Text>
      {relays && <View testID="approval-recommendation-limited" style={styles.record}>
        <Text style={styles.value}>The excluded relays could hold a newer list. This replacement may miss changes that were not returned by the reachable relays.</Text>
        <Text style={styles.value}>This approval applies only to this publication. Your Network relay settings stay unchanged.</Text>
        <Text style={styles.label}>Excluded from this publication</Text>
        <Text testID="approval-recommendation-excluded" selectable style={styles.destination}>{relays.join('\n')}</Text>
      </View>}
    </>
  );
}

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

function PublicProfileContent({content}: {content: string}) {
  const {styles} = useShellStyles(createStyles);
  const rows = publicProfileRows(content);
  return <View style={styles.record}>
    <Text style={styles.sectionTitle} accessibilityRole="header">What becomes public</Text>
    <Text style={styles.value}>This replaces the profile for the signing identity above. Fields left out of the new profile are removed.</Text>
    {rows === null ? <ReviewText testID="approval-sheet-content" style={styles.content} text={content}/>
      : rows.length === 0 ? <Text style={styles.value}>The new profile has no fields.</Text>
      : rows.map(row => <View key={row.label} style={styles.field}>
          <Text style={styles.label}>{row.label}</Text>
          <Text selectable style={styles.content}>{signingReviewText(row.value)}</Text>
        </View>)}
  </View>;
}

function ListChangeReview({list}: {list: NonNullable<ApprovalItem['bookmarks']>}) {
  const {styles} = useShellStyles(createStyles);
  if (!list.members) return <View>
    <Text style={styles.value}>Your selected relays receive the encrypted bookmark list.</Text>
    <Text style={styles.label}>Event references</Text>
    <Text selectable style={styles.mono}>{list.items.join('\n')}</Text>
  </View>;
  return <View>
    <Text style={styles.value}>Your selected relays receive the updated list. Membership is public.</Text>
    {list.title && <Text selectable style={styles.value}>New public title · {signingReviewText(list.title)}</Text>}
    {list.members.identifier && <Text selectable style={styles.mono}>{signingReviewText(list.members.identifier)}</Text>}
    <Text style={styles.label}>Changed public keys</Text>
    <Text selectable style={styles.mono}>{list.items.join('\n')}</Text>
  </View>;
}

function EventReview({item, busy, confirmed, onConfirm}: {
  item: ApprovalItem; busy: boolean; confirmed: boolean; onConfirm(): void;
}) {
  const {styles} = useShellStyles(createStyles);
  const record = item.appData?.record;
  const content = item.direct?.plaintext ?? item.event.event.content;
  const plain = !(item.common || item.bookmarks || item.recommendation || record || item.replacement || item.direct);
  if (item.event.event.kind === 0) return <PublicProfileContent content={item.event.event.content}/>;
  return <View style={styles.record}>
    {item.replacement && <ListReplacementReview replacement={item.replacement} confirmed={confirmed} busy={busy} onChange={onConfirm}/>}
    {item.recommendation && <RecommendationDetails item={item}/>}
    {item.durableDelivery && <Text style={styles.value}>If a relay does not confirm delivery, Hypergolic will retry this signed event at the approved destinations while the app is open.</Text>}
    {item.direct && <View>
      <Text style={styles.label}>Encrypted for</Text>
      <Text selectable style={styles.mono}>{item.direct.recipient}</Text>
      <Text style={styles.value}>{item.direct.encryption === 'nip04' ? 'NIP-04' : 'NIP-44'} kind 4 message</Text>
    </View>}
    {item.bookmarks && <ListChangeReview list={item.bookmarks}/>}
    {record && <AppDataRecordReview record={record} content={item.event.event.content}/>}
    {requiresNewFollowListConfirmation(item) && <NewFollowListConsent confirmed={confirmed} busy={busy} onChange={onConfirm}/>}
    {item.common && <><Text style={styles.label}>Targets</Text><Text selectable style={styles.mono}>{commonTargets(item.common)}</Text></>}
    {item.common?.request.type==='common.report'&&<><Text style={styles.label}>Report reason</Text><Text style={styles.value}>{signingReviewText(item.common.request.reason)}</Text></>}
    {plain && eventSubjects(item.event.event).map(subject => <View key={subject.label} style={styles.field}>
      <Text style={styles.label}>{subject.label}</Text>
      <ReviewText style={styles.mono} text={subject.values.join('\n')}/>
    </View>)}
    {hasOwnContent({...item.event.event, content}) && <>
      <Text style={styles.label}>{item.event.event.kind === 7 ? 'Reaction' : 'Content'}</Text>
      <ReviewText testID="approval-sheet-content" style={styles.content} text={content}/>
    </>}
  </View>;
}

const localTime = (seconds: number) => new Date(seconds * 1000).toLocaleString(undefined,
  {year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit'});

function Review({ item, nappletTitle, accountName, busy, error, onApprove, onReject, onDismiss }: Omit<ApprovalSheetProps, 'item'> & { item: ApprovalItem }) {
  const { styles } = useShellStyles(createStyles);
  const control = useReviewControl(item.id);
  const reject = useRef<ViewInstance>(null);
  const [details, setDetails] = useState(false);
  const insets = useSafeAreaInsets();
  const { width, height, fontScale } = useWindowDimensions();
  const wideFooter = width > height && fontScale <= 1.4;
  const scrollActions = height < 480 && fontScale > 1.4;
  const publisherNpub = formatNpub(item.origin.publisher);
  const manifestEventId = snapshotEventId(item.origin.appId);
  // A confirmation covers only the comparison it was given for.
  const [confirmedChange, setConfirmedChange] = useState<unknown>(null);
  const comparison = item.replacement?.status === 'compared' ? item.replacement.change : item.replacement?.status ?? item.id;
  const confirmed = confirmedChange === comparison;
  const approveDisabled = busy || !control.ready || item.replacement?.status === 'checking' || (requiresListConfirmation(item) && !confirmed);
  const decline = () => { if (!busy) onReject(item.id); };
  const dismiss = () => { if (!busy) onDismiss(item.id); };
  const actions = <View style={[styles.actions, wideFooter && styles.actionsLandscape]}>
    <SecondaryActions busy={busy} reject={reject} rejectItem={decline} dismiss={dismiss}/>
    <ThumbAction testID="approval-sheet-approve" label={busy ? 'Signing and publishing…' : 'Continue to signer'}
      accessibilityLabel="Continue to signer" disabled={approveDisabled}
      style={wideFooter ? styles.actionLandscape : undefined}
      onPress={() => onApprove(item.id, confirmed ? item.id : undefined)} />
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
          <EventReview item={item} busy={busy} confirmed={confirmed}
            onConfirm={() => setConfirmedChange(confirmed ? null : comparison)}/>
          <PublicationRoute item={item}/>
          <View style={styles.divider} />
          <Text style={styles.metadata}>Dated {localTime(item.event.event.created_at)}</Text>
          <Text style={styles.metadata}>Event kind {item.event.event.kind} · {item.event.event.tags.length} {item.event.event.tags.length === 1 ? 'tag' : 'tags'}</Text>
          {manifestEventId && <><Text style={styles.label}>Snapshot (kind 5129)</Text><Text selectable style={styles.mono}>{manifestEventId}</Text></>}
          <Text style={styles.label}>Napplet publisher</Text>
          <Text testID="approval-sheet-publisher" selectable style={styles.mono}>{item.origin.publisher}{'\n'}{publisherNpub}</Text>
          <Pressable testID="approval-sheet-details" accessibilityRole="button" accessibilityState={{ expanded: details, disabled: busy }} disabled={busy} onPress={() => setDetails(value => !value)} style={({ pressed }) => [styles.details, pressed && styles.pressed]}>
            <Text style={styles.detailsText}>{details ? 'Hide exact event' : 'Show exact event'}</Text>
          </Pressable>
          {details && <ReviewText format="json" style={styles.json} text={JSON.stringify({ event: item.event.event, hash: item.event.hash }, null, 2)}/>}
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
  sectionTitle: { fontFamily: fonts.strong, color: colors.text, fontSize: 20 },
  field: { gap: 3, paddingVertical: 8, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: colors.border },
  divider: { height: 1, backgroundColor: colors.border, marginVertical: 2 },
  label: { fontFamily: fonts.medium, color: colors.muted, fontSize: 15 },
  value: { fontFamily: fonts.body, color: colors.text, fontSize: 17, lineHeight: 25 },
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
