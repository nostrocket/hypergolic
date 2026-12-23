import {useState, type ReactNode} from 'react';
import {ScrollView, StatusBar, StyleSheet, Text, View, useWindowDimensions} from 'react-native';
import {SafeAreaProvider, SafeAreaView} from 'react-native-safe-area-context';
import {publishedCapabilityCompatibility, type NappletConsentReview} from '../napplets/first-open-consent';
import type {PublishedUpdateReview} from '../napplets/published-session';
import {compactPublisher} from '../security/public-identity';
import {reviewAnswer, type ReviewAnswer} from '../napplets/saved-data-offer';
import {SavedDataChoice} from './SavedDataChoice';
import {SecretsChoice} from './SecretsChoice';
import {launchAccessCopy, LEGACY_MANIFEST_NOTICE} from './launch-access-copy';
import {reviewStyles} from './review-styles';
import {ShellModal} from './ShellModal';
import {ShellPressable as Pressable} from './ShellPressable';
import {TrustedBand} from './TrustedBand';
import {useReviewPerson} from './useReviewPerson';
import {useReviewControl} from './useReviewControl';
import {useShellStyles, type ShellPalette, type ShellFonts} from './theme';
import {changedUpdateAccess, releaseLabels} from './update-presentation';

type Decision = {sessionId: string; decide(answer: ReviewAnswer): void; embedded?: boolean};
type Update = {request: PublishedUpdateReview};
type Access = Pick<NappletConsentReview, 'domains' | 'optionalDomains' | 'publisher' | 'appId'>;

function ReviewFrame({sessionId, decide, embedded, children, access = false, answer = true}: Decision & {
  children: ReactNode; access?: boolean; answer?: ReviewAnswer;
}) {
  const {styles,isDark} = useShellStyles(createStyles);
  const {fontScale, width, height} = useWindowDimensions();
  const stack = width < 330 || fontScale > (access ? 1.18 : 1.65);
  const cancel = () => decide(false);
  const control = useReviewControl(sessionId);
  const prefix = access ? 'published-update-access-' : 'published-update-';
  const content = <View style={styles.screen} accessibilityViewIsModal onAccessibilityEscape={cancel}
    testID={access ? prefix + sessionId : prefix + 'review-' + sessionId}>
    <StatusBar hidden={false} barStyle={isDark ? 'light-content' : 'dark-content'} />
    <ScrollView style={styles.scroll} contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
      {children}
    </ScrollView>
    <View style={[styles.actions, styles.footer, stack && height > 450 && styles.stacked]}>
      <Pressable accessibilityRole="button" testID={prefix + 'cancel-' + sessionId} onPress={cancel} style={[styles.secondary,styles.choice]}>
        <Text style={styles.secondaryText}>Later</Text>
      </Pressable>
      <Pressable accessibilityRole="button" testID={prefix + 'accept-' + sessionId} disabled={!control.ready}
        onPress={() => decide(answer)} style={[styles.primary,styles.choice]}>
        <Text style={styles.primaryText}>{access ? 'Allow and update' : 'Update'}</Text>
      </Pressable>
    </View>
  </View>;
  if (embedded) return <View style={styles.screen} onLayout={control.onShow}>{content}</View>;
  return <ShellModal visible animationType="none" presentationStyle="fullScreen" onRequestClose={cancel} onShow={control.onShow}>
    <SafeAreaProvider><SafeAreaView style={styles.screen}>{content}</SafeAreaView></SafeAreaProvider>
  </ShellModal>;
}

function Disclosure({label, id, children}: {label: string; id: string; children: ReactNode}) {
  const {styles} = useShellStyles(createStyles);
  const [expanded, setExpanded] = useState(false);
  return <View style={styles.disclosure}>
    <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{expanded}} testID={id}
      style={styles.row} onPress={() => setExpanded(value => !value)}>
      <Text style={styles.item}>{label}</Text>
      <Text accessible={false} style={styles.toggle}>{expanded ? '−' : '+'}</Text>
    </Pressable>
    {expanded && <View style={styles.group}>{children}</View>}
  </View>;
}

function Publisher({publisher}: {publisher: string}) {
  const {styles} = useShellStyles(createStyles);
  const person = useReviewPerson(publisher)?.person;
  return <View style={styles.byline}>
    {!!person?.name && <Text style={styles.item}>By {person.name}</Text>}
    <Text style={styles.label}>{person?.saved ? 'Saved name' : 'Publisher'} · {compactPublisher(publisher)}</Text>
  </View>;
}

function TechnicalDetails({request}: {request: Access & Partial<PublishedUpdateReview>}) {
  const {styles} = useShellStyles(createStyles);
  return <Disclosure id="update-technical" label="Technical details">
    <Text style={styles.label}>Publisher public key</Text><Text selectable style={styles.mono}>{request.publisher}</Text>
    <Text style={styles.label}>Napplet identifier</Text><Text selectable style={styles.mono}>{request.appId}</Text>
    {request.previousEventId && <>
      <Text style={styles.label}>Current release · event ID</Text><Text selectable style={styles.mono}>{request.previousEventId}</Text>
      <Text style={styles.label}>Proposed release · event ID</Text><Text selectable style={styles.mono}>{request.nextEventId}</Text>
    </>}
    <Text style={styles.mono}>{request.previousEventId ? 'Requested access: ' : 'The update requests: '}{request.domains.join(', ') || 'none'}</Text>
    {!!request.optionalDomains.length && <Text style={styles.mono}>Optional access · {request.optionalDomains.join(', ')}</Text>}
  </Disclosure>;
}

function Permissions({request}: {request: Access}) {
  const {styles} = useShellStyles(createStyles);
  const {unsupportedDomains,unsupportedOptionalDomains} = publishedCapabilityCompatibility(request.domains,request.optionalDomains);
  const missing = new Set([...unsupportedDomains,...unsupportedOptionalDomains]);
  const required = new Set(request.domains);
  return <>{[...request.domains,...request.optionalDomains].map(domain => {
    const copy = launchAccessCopy(domain, missing.has(domain));
    return <View key={domain} style={styles.byline}>
      <Text style={styles.item}>{copy.name} · {required.has(domain) ? 'Required' : 'Optional'}</Text>
      <Text style={styles.detail}>{copy.description}</Text>
    </View>;
  })}</>;
}

function Compatibility({request}: {request: Access}) {
  const {styles} = useShellStyles(createStyles);
  const {unsupportedDomains,unsupportedOptionalDomains} = publishedCapabilityCompatibility(request.domains,request.optionalDomains);
  return <>
    {!!unsupportedDomains.length && <Text style={styles.warning}>Required access unavailable · {unsupportedDomains.join(', ')}. Some features will be limited.</Text>}
    {!!unsupportedOptionalDomains.length && <Text style={styles.detail}>Optional access unavailable · {unsupportedOptionalDomains.join(', ')}</Text>}
  </>;
}

function ReleaseNotes({notes}: {notes: string | undefined}) {
  const {styles} = useShellStyles(createStyles);
  const [expanded, expand] = useState(false);
  const long = !!notes && (notes.length > 220 || notes.split('\n').length > 4);
  return <View style={styles.byline}>
    <Text accessibilityRole="header" style={styles.item}>What’s new</Text>
    <Text numberOfLines={long && !expanded ? 4 : undefined} style={styles.detail}>{notes ?? 'The publisher didn’t include release notes.'}</Text>
    {long && <Pressable testID="update-notes" accessibilityRole="button" accessibilityState={{expanded}}
      style={styles.row} onPress={() => expand(value => !value)}>
      <Text style={styles.item}>{expanded ? 'Show less' : 'Read full release notes'}</Text>
    </Pressable>}
  </View>;
}

function Versions({request}: Update) {
  const {styles} = useShellStyles(createStyles);
  const [current, proposed] = releaseLabels(request);
  return <View style={styles.summary}>
    <View style={styles.line}><Text style={styles.label}>Current version</Text><Text style={styles.item}>{current}</Text></View>
    <View style={styles.line}><Text style={styles.label}>New version</Text><Text style={styles.item}>{proposed}</Text></View>
  </View>;
}

function carriedOver(data: boolean, settings: boolean) {
  if (data) return settings ? 'Saved data and napplet settings are copied to the new version. ' : 'Saved data is copied to the new version. ';
  return settings ? 'Napplet settings are copied to the new version. ' : '';
}

export function UpdateVersionReview({title, request, ...decision}: Decision & Update & {title:string}) {
  const {styles} = useShellStyles(createStyles);
  const [ownDataFor, chooseOwnData] = useState<string | null>(null);
  const [secretsFor, keepSecretsFor] = useState<string | null>(null);
  const {savedData, settings, nextEventId} = request;
  const ownData = ownDataFor === nextEventId, keepSecrets = secretsFor === nextEventId;
  const secrets = settings && settings !== 'unreadable' ? settings.secrets : [];
  const changes = changedUpdateAccess(request, domain => launchAccessCopy(domain,false).name);
  return <ReviewFrame key={nextEventId} {...decision} answer={reviewAnswer(true, ownData, keepSecrets)}>
    <TrustedBand label="Napplet update" />
    <View style={styles.content}>
      <Text accessibilityRole="header" style={styles.title}>Update {title}?</Text>
      {request.neighborhood ? <Text style={styles.detail}>Publisher · {compactPublisher(request.publisher)}{'\n'}Received through {request.neighborhood}</Text>
        : <Publisher publisher={request.publisher}/>}
      {request.changedCandidate && <Text style={styles.warning}>The release changed. Review this version before updating.</Text>}
      {request.legacyManifest && <Text style={styles.warning}>{LEGACY_MANIFEST_NOTICE}</Text>}
      <Versions request={request}/>
      <View style={styles.byline}>
        {changes.map(line => <Text key={line} style={styles.item}>{line}</Text>)}
        {request.readsMessages && <Text style={styles.item}>Can read your private messages now. The new version will have to ask.</Text>}
        <Compatibility request={request}/>
      </View>
      <ReleaseNotes notes={request.proposedRelease?.notes}/>
      {savedData && <SavedDataChoice offer={savedData} updating ownData={ownData}
        onChange={own => chooseOwnData(own ? nextEventId : null)}/>}
      {!!secrets.length && <SecretsChoice secrets={secrets} keep={keepSecrets}
        onChange={keep => keepSecretsFor(keep ? nextEventId : null)}/>}
      {settings === 'unreadable' && <Text style={styles.warning}>Your settings for this napplet can’t be read. The new version starts with its defaults.</Text>}
      <Text style={styles.detail}>{carriedOver(!savedData, settings !== undefined && settings !== 'unreadable')}Updating closes open cards for this napplet. Unsaved changes and pending signing requests will be lost.</Text>
      <View>
        <Disclosure id="update-permissions" label="Requested permissions"><Permissions request={request}/></Disclosure>
        <TechnicalDetails request={request}/>
      </View>
    </View>
  </ReviewFrame>;
}

export function UpdateAccessReview({request, ...decision}: Decision & {request: NappletConsentReview}) {
  const {styles} = useShellStyles(createStyles);
  return <ReviewFrame {...decision} access>
    <TrustedBand label="Permissions"/>
    <View style={styles.content}>
      <Text accessibilityRole="header" style={styles.title}>Allow changed access?</Text>
      <Text style={styles.item}>{request.appId} · {compactPublisher(request.publisher)}</Text>
      <Compatibility request={request}/>
      {!!request.optionalDomains.length && <Text style={styles.detail}>Updating also grants available optional access.</Text>}
      <Permissions request={request}/>
      <TechnicalDetails request={request}/>
    </View>
  </ReviewFrame>;
}

const createStyles = (colors: ShellPalette, fonts: ShellFonts) => StyleSheet.create({
  ...reviewStyles(colors, fonts),
  screen: {flex:1,backgroundColor:colors.surface},
  scroll: {flex:1},
  body: {paddingBottom:16},
  content: {paddingHorizontal:20,paddingTop:18,gap:15},
  byline: {gap:5},
  detail: {fontFamily:fonts.body,color:colors.muted,fontSize:15,lineHeight:21},
  item: {fontFamily:fonts.strong,color:colors.text,fontSize:16,flexShrink:1},
  line: {flexDirection:'row',flexWrap:'wrap',justifyContent:'space-between',alignItems:'center',gap:8,paddingVertical:3},
  disclosure: {borderTopWidth:StyleSheet.hairlineWidth,borderColor:colors.border},
  row: {flexDirection:'row',alignItems:'center',justifyContent:'space-between',gap:12,paddingVertical:10},
  toggle: {fontFamily:fonts.medium,color:colors.accent,fontSize:21},
  group: {gap:10,paddingBottom:15},
  footer: {flexDirection:'row',paddingBottom:12},
  choice: {flexGrow:1,flexBasis:'auto'},
  stacked: {flexDirection:'column'},
  warning: {fontFamily:fonts.medium,color:colors.accessOptionalUnavailable,fontSize:16,lineHeight:23},
});
