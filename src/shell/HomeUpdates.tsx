import {type RefObject, useContext, useEffect, useImperativeHandle, useRef, useState} from 'react';
import {ActivityIndicator, ScrollView, StyleSheet, Switch, Text, View} from 'react-native';
import {ShellModal as Modal} from './ShellModal';
import {SafeAreaProvider, SafeAreaView} from 'react-native-safe-area-context';
import type {NappletConsentReview} from '../napplets/first-open-consent';
import type {PublishedUpdateReview, PublishedUpdateStage} from '../napplets/published-session';
import type {LookupMetrics} from '../napplets/interactive-lookup';
import type {ReviewAnswer} from '../napplets/saved-data-offer';
import {ShellPressable} from './ShellPressable';
import {PublishedUpdateContext} from './PublishedUpdateContext';
import {UpdateAccessReview, UpdateVersionReview} from './UpdateReview';
import {reviewStyles} from './review-styles';
import {useShellStyles, type ShellPalette, type ShellFonts} from './theme';
import {checkLabel, updateActivity, updateDetails, updateFailure, type DisplayUpdate, type UpdateFailure} from './update-presentation';
import type {usePinUpdates} from './usePinUpdates';

export type HomeUpdateModel = ReturnType<typeof usePinUpdates>;
type Step = {kind:'version'; request: PublishedUpdateReview} | {kind:'access'; request: NappletConsentReview};
type Page = 'list' | DisplayUpdate;

export function UpdateBadge({entry, disabled, review}: {
  entry: DisplayUpdate; disabled: boolean; review(entry: DisplayUpdate): void;
}) {
  const {styles} = useShellStyles(createStyles, true);
  return <ShellPressable testID={'home-update-' + entry.pin.id} accessibilityRole="button"
    accessibilityLabel={'Update available for ' + entry.pin.title} accessibilityHint="Review this update"
    disabled={disabled} onPress={() => review(entry)} style={styles.hit}>
    <View pointerEvents="none" style={styles.badge}>
      <View style={styles.arrow} /><View style={styles.stem} /><View style={styles.floor} />
    </View>
  </ShellPressable>;
}

function UpdateList({model, review}: {model: HomeUpdateModel; review(entry: DisplayUpdate): void}) {
  const {styles, colors} = useShellStyles(createStyles);
  const available = model.entries.filter(entry => entry.eventId);
  const others = model.entries.filter(entry => !entry.eventId);
  const label = available.length ? 'Available updates' : 'No updates found';
  return <>
    <View style={styles.panel}>
      <View style={styles.line}>
        <Text style={styles.name}>Check daily</Text>
        <Switch testID="updates-daily" accessibilityLabel="Check daily" value={!model.manualOnly}
          onValueChange={next => model.setManualOnly(!next)} trackColor={{true: colors.primary}} />
      </View>
      <Text style={styles.label}>Checks send pinned napplet addresses to your Lookup relays. Only signed release details are checked.</Text>
      <Text style={styles.label}>{model.manualOnly ? 'Manual checks only.' : 'Checks run while the shell is open. You decide what to install.'}</Text>
      <ShellPressable testID="updates-now" accessibilityLabel={model.busy ? 'Checking…' : 'Check now'} accessibilityRole="button" style={styles.primary} disabled={model.busy || !model.entries.length}
        accessibilityState={{busy:model.busy}} onPress={() => model.checkNow()}>
        <Text style={styles.primaryText}>{model.busy ? 'Checking…' : 'Check now'}</Text>
      </ShellPressable>
    </View>
    {model.error && <Text accessibilityLiveRegion="polite" style={styles.warning}>{model.error}</Text>}
    {!model.entries.length ? <Text style={styles.text}>Pin a published napplet to check for updates. Fixed snapshots stay on their saved release.</Text>
      : <Text accessibilityRole="header" accessibilityLiveRegion="polite" style={styles.section}>
        {model.busy ? 'Checking pinned napplets…' : !available.length && others.some(item => !item.checkedAt || item.failed) ? 'Pinned napplets' : label}
      </Text>}
    {available.map(entry => <ShellPressable key={entry.pin.id} testID={'updates-review-' + entry.pin.id}
      accessibilityRole="button" onPress={() => review(entry)} style={styles.panel}>
      <Text style={styles.name}>{entry.pin.title}</Text>
      <Text style={styles.label}>{checkLabel(entry)}</Text>
      <Text style={styles.action}>Review update</Text>
    </ShellPressable>)}
    {!!others.length && !!available.length && <Text accessibilityRole="header" style={styles.section}>Other pinned napplets</Text>}
    {others.map(entry => <View key={entry.pin.id} style={styles.item}>
      <Text style={styles.name}>{entry.pin.title}</Text><Text style={entry.failed ? styles.warning : styles.label}>{checkLabel(entry)}</Text>
    </View>)}
  </>;
}

function UpdateProblem({problem, retry}: {problem: UpdateFailure; retry(): void}) {
  const {styles} = useShellStyles(createStyles);
  const [details, show] = useState(false);
  return <View style={styles.panel}>
    <Text accessibilityRole="alert" style={styles.text}>{problem.text}</Text>
    {problem.retry && <ShellPressable testID="updates-retry" accessibilityRole="button"
      accessibilityHint="Starts a new update review" style={styles.primary} onPress={retry}>
      <Text style={styles.primaryText}>Retry</Text>
    </ShellPressable>}
    <ShellPressable testID="updates-details" accessibilityRole="button" accessibilityState={{expanded: details}}
      onPress={() => show(value => !value)}>
      <Text style={styles.action}>{details ? 'Hide details' : 'Show details'}</Text>
    </ShellPressable>
    {details && <Text selectable style={styles.mono}>{updateDetails(problem)}</Text>}
  </View>;
}

function UpdateFromHome({entry, close, cancel}: {
  entry: DisplayUpdate; close(): void; cancel: RefObject<(() => void) | null>;
}) {
  const {styles, colors} = useShellStyles(createStyles);
  const check = useContext(PublishedUpdateContext);
  const [attempt, start] = useState(() => ({check, entry}));
  const [step, setStep] = useState<Step>();
  const [stage, setStage] = useState<PublishedUpdateStage>('lookup');
  const [failure, setFailure] = useState<UpdateFailure>();
  const pending = useRef<AbortController | null>(null);
  useImperativeHandle(cancel, () => () => pending.current?.abort(), []);
  const decision = useRef<{step: Step; resolve(answer: ReviewAnswer): void} | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    pending.current = controller;
    const {signal} = controller;
    let current: PublishedUpdateStage = 'lookup';
    let metrics: LookupMetrics | undefined;
    function progress(next: PublishedUpdateStage, report?: LookupMetrics) {
      if (signal.aborted) return;
      current = next;
      if (report) metrics = report;
      setStage(next);
    }
    const ask = (next: Step) => new Promise<ReviewAnswer>(resolve => {
      if (signal.aborted) return resolve(false);
      decision.current = {step:next, resolve};
      setStep(next);
    });
    async function run() {
      if (signal.aborted) return;
      try {
        if (!attempt.check) throw new Error('Update unavailable');
        const installed = await attempt.check(attempt.entry.pin, signal,
          request => ask({kind:'version',request}), request => ask({kind:'access',request}), false, 'home', attempt.entry.eventId, progress);
        if (!signal.aborted && !installed) setFailure({where:'Release comparison', retry:false, metrics,
          text:'No newer signed release was found. Keep your current version and check for updates later.'});
      } catch (error) {
        if (signal.aborted) return;
        setFailure(updateFailure(error, current, metrics));
      }
    }
    queueMicrotask(() => void run());
    return () => { controller.abort(); decision.current?.resolve(false); decision.current = null; };
  }, [attempt]);
  function retry() {
    if (!pending.current || pending.current.signal.aborted) return;
    pending.current.abort();
    setStage('lookup');
    setFailure(undefined);
    start({check, entry});
  }
  function decide(answer: ReviewAnswer) {
    const selected = decision.current;
    if (!selected || selected.step !== step) return;
    decision.current = null;
    selected.resolve(answer);
    setStep(undefined);
    if (!answer) close();
  }
  if (step?.kind === 'version') return <UpdateVersionReview embedded title={entry.pin.title} sessionId={entry.pin.id} request={step.request} decide={decide} />;
  if (step?.kind === 'access') return <UpdateAccessReview embedded sessionId={entry.pin.id} request={step.request} decide={decide} />;
  return <ScrollView contentContainerStyle={styles.body}>
    <ShellPressable testID="updates-done" accessibilityRole="button" onPress={close} style={styles.done}>
      <Text style={styles.action}>{failure ? 'Done' : 'Cancel'}</Text>
    </ShellPressable>
    <Text accessibilityRole="header" style={styles.name}>{entry.pin.title}</Text>
    {failure ? <UpdateProblem problem={failure} retry={retry} /> :
      <View style={styles.panel}><ActivityIndicator color={colors.accent} />
        <Text accessibilityLiveRegion="polite" style={styles.text}>{updateActivity[stage]}</Text>
      </View>}
    {!!entry.checkedAt && <Text style={styles.label}>{checkLabel(entry)}</Text>}
  </ScrollView>;
}

export function HomeUpdates({model, page, navigate}: {
  model: HomeUpdateModel; page: Page; navigate(page?: Page): void;
}) {
  const {styles} = useShellStyles(createStyles);
  const cancel = useRef<(() => void) | null>(null);
  const close = () => { cancel.current?.(); navigate(); };
  const list = page === 'list';
  return <Modal visible animationType="slide" onRequestClose={close} presentationStyle="fullScreen">
    <SafeAreaProvider><SafeAreaView style={styles.screen} onAccessibilityEscape={close}>
      {list ? <><View style={styles.header}>
        <Text accessibilityRole="header" style={styles.heading}>Updates</Text>
        <ShellPressable testID="updates-done" accessibilityRole="button" onPress={close} style={styles.done}>
          <Text style={styles.action}>Done</Text>
        </ShellPressable>
      </View>
      <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
        <UpdateList model={model} review={navigate} />
      </ScrollView></> : <UpdateFromHome key={page.pin.id} entry={page} cancel={cancel} close={close} />}
    </SafeAreaView></SafeAreaProvider>
  </Modal>;
}

const createStyles = (colors: ShellPalette, fonts: ShellFonts) => StyleSheet.create({
  ...reviewStyles(colors,fonts),
  hit:{position:'absolute',left:'50%',marginLeft:6,top:0,width:48,height:48,alignItems:'center',paddingTop:3,zIndex:1},
  badge:{width:22,height:22,borderWidth:2,borderRadius:11,borderColor:colors.surface,backgroundColor:colors.primary,alignItems:'center'},
  arrow:{position:'absolute',top:6,width:7,height:7,borderRightWidth:2,borderBottomWidth:2,borderColor:colors.onPrimary,transform:[{rotate:'45deg'}]},
  stem:{position:'absolute',top:3,width:2,height:8,backgroundColor:colors.onPrimary},
  floor:{position:'absolute',top:14,width:10,height:2,backgroundColor:colors.onPrimary,borderRadius:1},
  screen:{flex:1,backgroundColor:colors.background},
  header:{flexDirection:'row',alignItems:'center',justifyContent:'space-between',paddingHorizontal:20,paddingVertical:6},
  heading:{color:colors.text,fontFamily:fonts.strong,fontSize:25,flexShrink:1},
  done:{justifyContent:'center',alignItems:'flex-end',paddingHorizontal:5},
  body:{padding:18,paddingTop:6,paddingBottom:32,gap:12},
  panel:{backgroundColor:colors.surface,borderRadius:18,padding:18,gap:12},
  line:{flexDirection:'row',alignItems:'center',justifyContent:'space-between',gap:12},
  section:{color:colors.text,fontFamily:fonts.strong,fontSize:19,marginTop:12},
  name:{color:colors.text,fontFamily:fonts.strong,fontSize:17,flexShrink:1},
  action:{fontFamily:fonts.strong,fontSize:16,color:colors.accent},
  item:{borderBottomWidth:StyleSheet.hairlineWidth,borderColor:colors.subtle,paddingVertical:9,gap:4},
  warning:{color:colors.accessOptionalUnavailable,fontFamily:fonts.medium,fontSize:15},
});
