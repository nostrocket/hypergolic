import {UpdateVersionReview} from './UpdateReview';
import {SavedDataChoice} from './SavedDataChoice';
import {accepted, wantsOwnData, wantsSecrets} from '../napplets/saved-data-offer';
import { reviewStyles } from './review-styles';
import {useReviewControl} from './useReviewControl';
import { PublishedLaunchReview } from './PublishedLaunchReview';
import { reviewedAccessDetails } from './launch-access-copy';
import type { ReviewSlot } from './review-slot';
import { TrustedBand } from './TrustedBand';
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode, type Ref } from 'react';
import { AppState, ScrollView, StyleSheet, Text, View, type ViewInstance, useWindowDimensions } from 'react-native';
import { ShellModal as Modal } from './ShellModal';
import { ShellPressable as Pressable } from './ShellPressable';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { CatalogHandler } from '../routing/routing-catalog';
import type { RoutingReviewItem, RoutingReviewService, RoutingReviewRequest } from '../routing/routing-review';
import { compactPublisher, formatNpub } from '../security/public-identity';
import { verifiedPublicationIdentity } from '../napplets/verified-publication-identity';
import { profileToOpen, singlePublicKeyToOpen } from './intent-open-summary';
import { ProfileIntentHeading } from './ProfileIntentHeading';
import {publishedAppLabel,type RootIdentity,type SnapshotIdentity} from '../napplets/published-identity';
import { useShellStyles, type ShellPalette, type ShellFonts } from './theme';
const subscribe = () => () => {}, empty = () => null;
export function RoutingReview({service, reviewSlot, blocked = false}: {service: RoutingReviewService | null; reviewSlot?: ReviewSlot; blocked?: boolean}) {
  const item = useSyncExternalStore(service?.subscribe ?? subscribe, service?.getSnapshot ?? empty);
  const current = useSyncExternalStore(reviewSlot?.subscribe ?? subscribe, reviewSlot?.getSnapshot ?? empty);
  useEffect(() => {
    if (!service) return;
    const state = AppState.addEventListener('change', next => { if (next !== 'active') service.cancelAll(); else service.refresh(); });
    return () => state.remove();
  }, [service]);
  useEffect(() => { if (blocked) service?.cancelAll(); }, [blocked, service]);
  return service && item && !blocked && (!reviewSlot || current?.lane === 'routing' && current.item.id === item.id) ? <RoutingReviewSheet key={item.id} service={service} item={item} /> : null;
}
type IntentReviewRequest = Extract<RoutingReviewRequest, {kind: 'intent'}>;
function NappletIdentity({appId, publisher, fixture, snapshot, root}: {appId: string; publisher: string; fixture: string; snapshot?: SnapshotIdentity | undefined; root?: RootIdentity | undefined}) {
  const { styles } = useShellStyles(createStyles);
  const publication = root ?? snapshot;
  return <View style={styles.group}><Text selectable style={styles.text}>{publication?.title ?? publishedAppLabel(appId)}</Text>
    {publication && <PublicationDetails kind={publication.kind} eventId={publication.eventId}/>}
    <Text selectable style={styles.mono}>{formatNpub(publisher)}</Text>{fixture !== 'published' && <Text style={styles.detail}>Unsigned embedded test napplet</Text>}</View>;
}
function PublicationDetails({kind,eventId}: {kind:5129|15129;eventId:string}) {
  const {styles} = useShellStyles(createStyles);
  return <><Text style={styles.detail}>{kind === 15129 ? 'Publisher root (kind 15129)' : 'Snapshot (kind 5129)'}</Text><Text selectable style={styles.mono}>{eventId}</Text></>;
}
type PublishedOpenRequest = Extract<RoutingReviewRequest, {kind: 'published-open'}>;
type StandardReviewRequest = Exclude<RoutingReviewRequest, PublishedOpenRequest | {kind: 'published-update'}>;
function reviewTitle(request: StandardReviewRequest): string {
  switch (request.kind) {
    case 'intent': return request.selected ? 'Open with this napplet?' : 'Choose a handler';
    case 'discover': return 'No compatible napplet';
    case 'topic': return 'Allow this topic?';
    case 'permissions': return request.consent.accessGranted ? `Open ${request.consent.metadata.title}?` : 'Allow handler capabilities?';
    case 'channel': return 'Open this channel?';
  }
}
function IntentReviewDetails({request, selected, onSelect, remember, onRemember}: {request: IntentReviewRequest; selected: CatalogHandler | null; onSelect(value: CatalogHandler): void; remember: boolean; onRemember(): void}) {
  const { styles } = useShellStyles(createStyles);
  const payload = Object.prototype.hasOwnProperty.call(request.request, 'payload') ? JSON.stringify(request.request.payload, null, 2) : 'No payload supplied';
  return <>
    <Text style={styles.label}>Role and action</Text><Text selectable style={styles.text}>{request.request.archetype} / {request.request.action}</Text>
    <Text style={styles.label}>Payload convention</Text><Text selectable style={styles.mono}>{request.request.convention ?? 'Handler convention for this action'}</Text>
    <Text style={styles.label}>Payload shared with the selected handler</Text><Text selectable testID="routing-payload" style={styles.mono}>{payload}</Text>
    <Text style={styles.detail}>{request.newInstance ? 'Approval opens another view.' : 'A matching loaded view is reused when available.'} {request.request.behavior?.focus === false ? 'Your current view keeps focus.' : 'The handler receives focus.'}</Text>
    <Text style={styles.label}>Handler and publisher</Text>
    {request.candidates.map(handler => <Pressable key={handler.publisher + ':' + handler.appId} testID={'routing-candidate-' + handler.publisher + '-' + publishedAppLabel(handler.appId)} accessibilityRole="radio" accessibilityState={{selected: selected === handler}} onPress={() => onSelect(handler)} style={[styles.choice, selected === handler && styles.chosen]}>
      <Text style={styles.text}>{handler.title}</Text>{handler.manifest.kind !== 35129 && <PublicationDetails kind={handler.manifest.kind} eventId={handler.eventId}/>}
      <Text selectable style={styles.mono}>{formatNpub(handler.publisher)}</Text>
      {request.recommendation === handler && <Text style={styles.detail}>Suggested by the requesting napplet</Text>}
      <Text style={styles.detail}>{selected === handler ? 'Selected' : 'Choose this handler'}</Text>
    </Pressable>)}
    <Pressable testID="routing-remember" accessibilityRole="checkbox" accessibilityState={{checked: remember}} onPress={onRemember} style={styles.secondary}><Text style={styles.secondaryText}>{remember ? '✓ ' : ''}Use this napplet by default for {request.request.archetype}</Text></Pressable>
    <Text style={styles.detail}>You still approve each request. Change your choice in Settings → Default Napplets.</Text>
  </>;
}
function TopicReviewDetails({request}: {request: Extract<RoutingReviewRequest, {kind: 'topic'}>}) {
  const { styles } = useShellStyles(createStyles);
  return <><Text style={styles.label}>Exact topic</Text><Text selectable style={styles.mono}>{request.topic}</Text><Text style={styles.text}>Allow messages on this topic for this loaded session. Messages arrive only while Hypergolic is in the foreground. There is no background backlog.</Text></>;
}
function ChannelReviewDetails({request}: {request: Extract<RoutingReviewRequest, {kind: 'channel'}>}) {
  const { styles } = useShellStyles(createStyles);
  return <><Text style={styles.label}>Channel peer</Text><NappletIdentity {...request.peer}/><Text style={styles.text}>These two loaded views can exchange messages until the channel closes. Backgrounding, closing a view or changing identity closes the channel. Every new channel needs approval.</Text></>;
}
function PermissionReviewDetails({request}: {request: Extract<RoutingReviewRequest, {kind: 'permissions'}>}) {
  const { styles } = useShellStyles(createStyles);
  const { consent } = request;
  return <>
    <Text style={styles.label}>Handler</Text><NappletIdentity appId={consent.appId} publisher={consent.publisher} fixture="published" snapshot={consent.snapshot} root={consent.root}/>
    <Text style={styles.label}>Required capabilities</Text><Text selectable style={styles.text}>{consent.domains.join(', ') || 'None'}</Text>
    {consent.optionalDomains.length > 0 && <><Text style={styles.label}>Optional capabilities</Text><Text selectable style={styles.text}>{consent.optionalDomains.join(', ')}</Text></>}
    {(consent.domains.includes('keys') || consent.optionalDomains.includes('keys')) &&
      <Text style={styles.detail}>Keys lets this napplet use hardware shortcuts while it has focus.</Text>}
    {reviewedAccessDetails(consent.domains, consent.optionalDomains).map(detail => <Text key={detail} style={styles.text}>{detail}</Text>)}
    {consent.unsupportedDomains.length > 0 && <Text style={styles.detail}>Unavailable required capabilities: {consent.unsupportedDomains.join(', ')}.</Text>}
    {consent.unsupportedOptionalDomains.length > 0 && <Text style={styles.detail}>Unavailable optional capabilities: {consent.unsupportedOptionalDomains.join(', ')}.</Text>}
    {!consent.accessGranted && <Text style={styles.detail}>Hypergolic saves available access for this identity, publisher and app. Uploads, intent dispatch and new communication permissions still need their own approval.</Text>}
  </>;
}
function DiscoverDetails({convention}: {convention: string}) {
  const {styles} = useShellStyles(createStyles);
  return <>
    <Text selectable style={styles.mono}>{convention}</Text>
    <Text style={styles.text}>Open Discover to find a napplet for this task. Your request stays here. After opening a compatible napplet, come back and try again.</Text>
  </>;
}
function ReviewDetails({request, selected, onSelect, remember, onRemember}: {request: StandardReviewRequest; selected: CatalogHandler | null; onSelect(value: CatalogHandler): void; remember: boolean; onRemember(): void}) {
  switch (request.kind) {
    case 'intent': return <IntentReviewDetails request={request} selected={selected} onSelect={onSelect} remember={remember} onRemember={onRemember}/>;
    case 'discover': return <DiscoverDetails convention={request.convention}/>;
    case 'topic': return <TopicReviewDetails request={request}/>;
    case 'channel': return <ChannelReviewDetails request={request}/>;
    case 'permissions': return <PermissionReviewDetails request={request}/>;
  }
}
const reviewActions = { discover: 'Open Discover', intent: 'Approve dispatch', channel: 'Open channel once', permissions: 'Allow capabilities', topic: 'Allow this topic'} as const;
const primaryAction = (request: StandardReviewRequest) =>
  request.kind === 'permissions' && request.consent.accessGranted ? 'Open' : reviewActions[request.kind];
function openSummary(request: StandardReviewRequest, selected: CatalogHandler | null) {
  if (request.kind !== 'intent' || !request.selected || !selected) return null;
  const key = singlePublicKeyToOpen(request.request);
  if (!key) return null;
  const origin = request.origin;
  return {
    target: verifiedPublicationIdentity(selected.manifest).title,
    source: origin.root?.title ?? origin.snapshot?.title ?? publishedAppLabel(origin.appId),
    key: compactPublisher(key), publisher: compactPublisher(selected.publisher),
    profileKey: profileToOpen(request.request),
  };
}

function RequestDisclosure({summary, alternatives, children}: {summary: ReturnType<typeof openSummary>; alternatives: boolean; children: ReactNode}) {
  const {styles} = useShellStyles(createStyles);
  const [expanded, setExpanded] = useState(false);
  if (!summary) return <>{children}</>;
  return <>
    {!summary.profileKey && <>
      <Text style={styles.text}>{summary.source} wants to share one public key with {summary.target}.</Text>
      <View style={styles.summary}>
        <Text style={styles.label}>Public key to share</Text>
        <Text selectable style={styles.mono}>{summary.key}</Text>
        <Text style={styles.detail}>Publisher · {summary.publisher}</Text>
      </View>
    </>}
    <Pressable testID="routing-request-details" accessibilityRole="button" accessibilityState={{expanded}}
      onPress={() => setExpanded(value => !value)} style={styles.disclosure}>
      <Text style={styles.linkText}>{expanded ? 'Hide request details' : alternatives ? 'Choose another napplet or view details' : 'View request details'}</Text>
    </Pressable>
    {expanded && <>
      {summary.profileKey && <>
        <Text style={styles.label}>Profile address shared</Text><Text selectable style={styles.mono}>{formatNpub(summary.profileKey)}</Text>
      </>}
      {children}
    </>}
  </>;
}

function RoutingActions({primary, simple, disabled, landscape, accept, cancel, cancelControl}: {
  primary: string; simple: boolean; disabled: boolean; landscape: boolean; accept(): void; cancel(): void; cancelControl: Ref<ViewInstance>;
}) {
  const {styles} = useShellStyles(createStyles);
  return <View style={[styles.actions, landscape && styles.actionsLandscape]}>
    <Pressable accessibilityRole="button" testID="routing-approve" disabled={disabled} accessibilityState={{disabled}}
      style={[styles.primary, landscape && styles.actionLandscape]} onPress={accept}>
      <Text style={styles.primaryText}>{primary}</Text>
    </Pressable>
    <Pressable ref={cancelControl} accessibilityRole="button" testID="routing-cancel" onPress={cancel}
      style={[styles.secondary, landscape && styles.actionLandscape]}>
      <Text style={styles.secondaryText}>{simple ? 'Stay here' : 'Cancel'}</Text>
    </Pressable>
  </View>;
}

function RoutingReviewSheet({service, item}: {service: RoutingReviewService; item: RoutingReviewItem}) {
  const {request} = item;
  if (request.kind === 'published-update') return <UpdateVersionReview sessionId={request.session.id} title={request.session.title}
    request={request.update} decide={answer => service.decide(item.id, {allow: accepted(answer), ...(wantsOwnData(answer) && {ownData: true}), ...(wantsSecrets(answer) && {keepSecrets: true})})}/>;
  if (request.kind === 'published-open') return <RoutingPublishedLaunchReview request={request} onCancel={() => service.decide(item.id, {allow:false})}
    onAccept={(legacyReadOnly, ownData) => service.decide(item.id, {allow: true, ...(legacyReadOnly && {legacyReadOnly: true}), ...(ownData && {ownData: true})})} />;
  return <StandardRoutingReview request={request} service={service} id={item.id}/>;
}

function ReviewHeading({summary, request}: {summary: ReturnType<typeof openSummary>; request: StandardReviewRequest}) {
  const {styles} = useShellStyles(createStyles);
  if (summary?.profileKey) return <>
    <ProfileIntentHeading pubkey={summary.profileKey} target={summary.target} origin={request.origin}/>
    <Text style={styles.detail}>Publisher · {summary.publisher}</Text>
  </>;
  return <Text accessibilityRole="header" style={styles.title}>{summary ? `Open ${summary.target}?` : reviewTitle(request)}</Text>;
}

function StandardRoutingReview({service, request, id}: {service: RoutingReviewService; request: StandardReviewRequest; id: string}) {
  const { styles } = useShellStyles(createStyles);
  const insets = useSafeAreaInsets();
  const { width, height, fontScale } = useWindowDimensions();
  const landscape = width > height && fontScale <= 1.4;
  const [selected, setSelected] = useState<CatalogHandler | null>(request.kind === 'intent' ? request.selected ?? request.recommendation ?? null : null);
  const [remember, setRemember] = useState(false);
  const [ownData, setOwnData] = useState(false);
  const savedData = request.kind === 'permissions' && request.consent.savedData;
  const cancelControl = useRef<ViewInstance>(null);
  const control = useReviewControl(id);
  const cancel = () => service.decide(id, {allow: false});
  const accept = () => service.decide(id, {allow: true, ...(selected ? {selected} : {}), remember, ...(ownData && {ownData: true})});
  const disabled = !control.ready || request.kind === 'intent' && selected === null;
  const summary = openSummary(request, selected);
  return <Modal visible onShow={() => {control.onShow(); cancelControl.current?.focus();}} transparent animationType="none" onRequestClose={cancel}>
    <View style={[styles.backdrop, {paddingLeft: insets.left, paddingRight: insets.right}]}><View accessibilityViewIsModal testID="routing-review" style={[styles.sheet, {paddingBottom: Math.max(16, insets.bottom)}]}>
      <TrustedBand />
      <ScrollView contentContainerStyle={styles.content}>
        <ReviewHeading request={request} summary={summary}/>
        <RequestDisclosure summary={summary} alternatives={request.kind === 'intent' && request.candidates.length > 1}>
          <View style={styles.summary}>
            <Text style={styles.label}>Requesting napplet</Text>
            <NappletIdentity {...request.origin}/>
          </View>
          {summary?.profileKey && request.kind === 'intent' && <>
            <Text style={styles.label}>Current requester access</Text><Text selectable style={styles.text}>{request.origin.domains.join(', ') || 'None'}</Text>
            <Text style={styles.label}>Exact request</Text><Text selectable style={styles.mono}>{JSON.stringify(request.request, null, 2)}</Text>
          </>}
          <ReviewDetails request={request} selected={selected} onSelect={value => {setSelected(value); setRemember(false);}} remember={remember} onRemember={() => setRemember(value => !value)}/>
        </RequestDisclosure>
        {savedData && <SavedDataChoice offer={savedData} updating={false} ownData={ownData} onChange={setOwnData}/>}
      </ScrollView>
      <RoutingActions primary={summary?.profileKey ? 'View profile' : summary ? `Open ${summary.target}` : primaryAction(request)} simple={summary !== null}
        disabled={disabled} landscape={landscape} accept={accept} cancel={cancel} cancelControl={cancelControl}/>
    </View></View>
  </Modal>;
}
const publishedReviewIds = { review: 'routing-review', approve: 'routing-approve', cancel: 'routing-cancel' };

function RoutingPublishedLaunchReview({ request, onAccept, onCancel }: {
  request: PublishedOpenRequest; onAccept(legacyReadOnly: boolean, ownData: boolean): void; onCancel(): void;
}) {
  const { styles } = useShellStyles(createStyles);
  const [legacyReadOnly, setLegacyReadOnly] = useState(false);
  const { source } = request;
  const origin = source.source === 'bundled'
    ? { label: `Requested by ${source.title} · built into Hypergolic` }
    : { label: `Requested by ${source.title}`, publisher: request.origin.publisher };
  return <PublishedLaunchReview target={request.target} source={origin} origin={request.origin} changesAccess={request.changesAccess}
    onCancel={onCancel} savedData={request.savedData} onAccept={ownData => onAccept(legacyReadOnly, ownData)} ids={publishedReviewIds} readOnly={legacyReadOnly}
    {...(legacyReadOnly && { approveLabel: 'Open read-only' })}>
    {request.legacyReadOnlyAvailable && <View style={styles.group}>
      <Pressable testID="routing-legacy-read-only" accessibilityRole="checkbox" accessibilityState={{checked: legacyReadOnly}}
        accessibilityLabel="Use legacy read-only mode" onPress={() => setLegacyReadOnly(value => !value)} style={styles.secondary}>
        <Text style={styles.secondaryText}>{legacyReadOnly ? '✓ ' : '□ '}Use legacy read-only mode</Text>
      </Pressable>
      <Text style={styles.detail}>Hypergolic supplies compatibility libraries and reads public content through your configured relays. Public HTTPS images use bounded native downloads. Results may be limited. Signing, publishing and uploads are unavailable in this mode.</Text>
    </View>}
  </PublishedLaunchReview>;
}

const createStyles = (colors: ShellPalette, fonts: ShellFonts) => StyleSheet.create({
  ...reviewStyles(colors, fonts),
  content: { gap: 12, padding: 20 },
  group: { gap: 6 },
  disclosure: { alignSelf: 'flex-start', minHeight: 44, justifyContent: 'center' },
  linkText: { fontFamily: fonts.medium, fontSize: 16, color: colors.accent },
  detail: { fontFamily: fonts.body, fontSize: 15, lineHeight: 22, color: colors.muted },
  choice: { padding: 16, gap: 6, borderWidth: 1, borderRadius: 14, borderColor: colors.border },
  chosen: { borderColor: colors.accent, backgroundColor: colors.raised },
  actionsLandscape: { flexDirection: 'row' },
  actionLandscape: { flex: 1 },
});
