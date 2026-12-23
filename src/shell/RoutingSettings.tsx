import {defaultTasks, packagedChoices, taskActions, type PackagedChoice} from '../routing/default-tasks';
import {verifiedPublicationIdentity} from '../napplets/verified-publication-identity';
import {publishedAppLabel} from '../napplets/published-identity';
import type {NappletConsentReview} from '../napplets/first-open-consent';
import {reviewAnswer, type ReviewAnswer} from '../napplets/saved-data-offer';
import type {SettingsActions} from './Shell';
import {PublishedLaunchReview} from './PublishedLaunchReview';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, StyleSheet, Text, View } from 'react-native';
import { ShellPressable as Pressable } from './ShellPressable';
import { PublicPreferenceImport } from './PublicPreferenceImport';
import type { CatalogHandler, CatalogSnapshot } from '../routing/routing-catalog';
import type { RoutingSettingsService } from '../routing/routing-settings';
import { formatNpub } from '../security/public-identity';
import { useShellStyles, type ShellPalette, type ShellFonts } from './theme';
function Action({id, title, disabled, onPress}: {id: string; title: string; disabled: boolean; onPress(): void}) {
  const { styles } = useShellStyles(createStyles);
  return <Pressable testID={id} accessibilityRole="button" accessibilityState={{disabled}} disabled={disabled} onPress={onPress} style={[styles.button, disabled && styles.disabled]}><Text style={styles.label}>{title}</Text></Pressable>;
}
const packageIds = {review:'routing-package-review', approve:'routing-package-approve', cancel:'routing-package-cancel'};

function HandlerIdentity({handler}: {handler: CatalogHandler}) {
  const {styles} = useShellStyles(createStyles);
  const title = verifiedPublicationIdentity(handler.manifest).title;
  return <View style={styles.identity}>
    <Text style={styles.title}>{title}</Text>
    {title !== handler.appId && <Text selectable style={styles.detail}>{publishedAppLabel(handler.appId)}</Text>}
    <Text selectable style={styles.mono}>{formatNpub(handler.publisher)}</Text>
  </View>;
}

function Task({task, busy, prefer, launch}: {
  task: ReturnType<typeof defaultTasks>[number]; busy: boolean;
  prefer(role: string, handler: CatalogHandler | null): void; launch(choice: PackagedChoice): void;
}) {
  const {styles} = useShellStyles(createStyles);
  const {role, selected} = task;
  return <View testID={'routing-task-' + role} style={styles.handler}>
    <Text accessibilityRole="header" style={styles.heading}>{task.title}</Text>
    {selected ? <><Text style={styles.detail}>Selected napplet</Text><HandlerIdentity handler={selected}/>
      {taskActions(selected, role).length === 0 && <Text style={styles.detail}>This version has no compatible actions.</Text>}
      <Action id={'routing-default-' + role + '-' + selected.publisher + '-' + selected.appId}
        title="Clear default" disabled={busy} onPress={() => prefer(role, null)} /></> :
      <Text style={styles.detail}>None selected</Text>}
    {task.handlers.map(handler => {
      if (handler === selected) return null;
      const key = handler.publisher + '-' + handler.appId;
      const actions = taskActions(handler, role);
      return <View key={key} style={styles.group}>
        <HandlerIdentity handler={handler}/>
        <Text style={styles.detail}>{actions.length ? 'Actions · ' + actions.join(', ') : 'No compatible actions'}</Text>
        {actions.length > 0 && <Action id={'routing-default-' + role + '-' + key} title="Use by default"
          disabled={busy} onPress={() => prefer(role, handler)} />}
      </View>;
    })}
    {task.packaged.map(choice => <View key={choice.eventId} style={styles.group}>
      <Text style={styles.title}>{choice.title}</Text>
      <Text selectable style={styles.mono}>{formatNpub(choice.publisher)}</Text>
      <Text style={styles.detail}>Included with Hypergolic. Open it once, then return here to choose it as your default.</Text>
      <Action id={'routing-packaged-' + role + '-' + choice.appId} title="Open to register" disabled={busy} onPress={() => launch(choice)}/>
    </View>)}
  </View>;
}

function Registrations({snapshot, busy, remove}: {snapshot: CatalogSnapshot; busy: boolean; remove(handler: CatalogHandler): void}) {
  const {styles} = useShellStyles(createStyles);
  return <>
    <Text accessibilityRole="header" style={styles.heading}>Registered napplets</Text>
    <Text style={styles.detail}>Removing a registration clears its defaults and keeps its saved data. Open the napplet again to register it.</Text>
    {snapshot.handlers.map(handler => {
      if (!handler.roles.length) return null;
      const key = handler.publisher + '-' + handler.appId;
      return <View key={key} testID={'routing-handler-' + key} style={styles.handler}>
        <HandlerIdentity handler={handler}/>
        <Action id={'routing-remove-' + key} title={'Remove registration for ' + handler.title} disabled={busy} onPress={() => remove(handler)} />
      </View>;
    })}
  </>;
}

export function RoutingSettings({service, open}: {service: RoutingSettingsService; open: SettingsActions['openPublished']}) {
  const { styles } = useShellStyles(createStyles);
  const [state, setState] = useState<{snapshot: CatalogSnapshot | null; busy: boolean; status: string}>({snapshot: null, busy: true, status: ''});
  const [packages, setPackages] = useState<readonly PackagedChoice[]>([]);
  const [review, setReview] = useState<{request: NappletConsentReview; decide(answer: ReviewAnswer): void} | null>(null);
  const pending = useRef<AbortController | null>(null);
  const [importing, setImporting] = useState<RoutingSettingsService | null>(null);
  const importOwner = useRef<RoutingSettingsService | null>(null);
  const finishImport = useCallback((snapshot?: CatalogSnapshot | null) => {
    if (importOwner.current !== service) return;
    importOwner.current = null;
    setImporting(null);
    if (snapshot) setState({snapshot, busy: false, status: 'Default handler saved from a published choice.'});
    else if (snapshot === null) setState(previous => ({...previous, status: 'Default handler saved. Reopen Settings to refresh the list.'}));
  }, [service]);
  function reserveImport() {
    if (state.busy || !state.snapshot || pending.current || importOwner.current === service) return false;
    importOwner.current = service;
    setImporting(service);
    return true;
  }
  useEffect(() => {
    let mounted = true;
    function refresh() {
      pending.current?.abort(); const controller = new AbortController(); pending.current = controller;
      void service.list({signal: controller.signal})
        .then(snapshot => {if (mounted && !controller.signal.aborted) setState({snapshot, busy: false, status: ''});})
        .catch(() => {if (mounted && !controller.signal.aborted) setState({snapshot: null, busy: false, status: 'Saved handlers are unavailable.'});})
        .finally(() => {if (pending.current === controller) pending.current = null;});
    }
    const load = new AbortController();
    void packagedChoices(service.packaged ?? [], load.signal).then(choices => {
      if (mounted) setPackages(choices);
    }).catch(() => {});
    refresh(); const subscription = AppState.addEventListener('change', next => {if (next === 'active') refresh(); else pending.current?.abort();});
    return () => {mounted = false; load.abort(); pending.current?.abort(); subscription.remove();};
  }, [service]);
  async function update(action: (signal: AbortSignal) => Promise<CatalogSnapshot>, status: string, failure = 'The change could not be completed. Reopen Settings to check saved handlers.') {
    if (state.busy || !state.snapshot || pending.current || importOwner.current === service) return;
    const controller = new AbortController(); pending.current = controller; setState(previous => ({...previous, busy: true, status: ''}));
    try {const snapshot = await action(controller.signal); if (!controller.signal.aborted) setState({snapshot, busy: false, status});}
    catch {if (!controller.signal.aborted) setState(previous => ({...previous, busy: false, status: failure}));}
    finally {if (pending.current === controller) pending.current = null;}
  }
  function launch(choice: PackagedChoice) {
    void update(async signal => {
      await open(choice.address, signal, request => new Promise<ReviewAnswer>(resolve => {
        if (signal.aborted || request.eventId !== choice.eventId) { resolve(false); return; }
        const finish = (answer: ReviewAnswer) => {
          signal.removeEventListener('abort', cancel);
          setReview(null);
          resolve(answer);
        };
        const cancel = () => finish(false);
        signal.addEventListener('abort', cancel, {once:true});
        setReview({request, decide:finish});
      }), choice.eventId);
      return service.list({signal});
    }, '', 'The napplet did not open. Your defaults are unchanged.');
  }
  const busy = state.busy || importing === service;
  const registered = state.snapshot?.handlers.some(handler => handler.roles.length > 0);
  const tasks = state.snapshot ? defaultTasks(state.snapshot, packages) : [];
  return <View style={styles.group}>
    <Text style={styles.detail}>Choose a napplet for each task under this identity. You still approve every request to share data.</Text>
    {state.snapshot && !registered && <Text testID="routing-empty" style={styles.detail}>No saved handlers for this identity.</Text>}
    {tasks.map(task => <Task key={task.role} task={task} busy={busy} launch={launch}
      prefer={(role, value) => {void update(signal => service.prefer(role, value, {signal}), value ? 'Default handler saved.' : 'Default cleared.');}} />)}
    {state.status !== '' && <Text testID="routing-settings-status" accessibilityLiveRegion="polite" style={styles.detail}>{state.status}</Text>}
    {service.publicPreferences && <PublicPreferenceImport service={service.publicPreferences}
      disabled={busy || !state.snapshot} reserve={reserveImport} finish={finishImport} />}
    {state.snapshot && registered && <Registrations snapshot={state.snapshot} busy={busy}
      remove={value => {void update(signal => service.remove(value, {signal}), 'Registration removed. Saved data remains.');}} />}
    {review && <PublishedLaunchReview target={{...review.request, requiredDomains:review.request.domains}} changesAccess={!review.request.accessGranted}
      savedData={review.request.savedData} onAccept={ownData => review.decide(reviewAnswer(true, ownData))} onCancel={() => review.decide(false)} ids={packageIds}/>}
  </View>;
}
const createStyles = (colors: ShellPalette, fonts: ShellFonts) => StyleSheet.create({
  group: {gap: 12},
  identity: {gap: 4},
  heading: {fontFamily: fonts.strong, fontSize: 20, color: colors.text},
  title: {fontFamily: fonts.strong, fontSize: 17, color: colors.text},
  detail: {fontFamily: fonts.body, color: colors.muted, fontSize: 15, lineHeight: 22},
  mono: {fontFamily: fonts.mono, color: colors.text, fontSize: 13, lineHeight: 20},
  handler: {gap: 12, padding: 16, borderRadius: 16, backgroundColor: colors.surface},
  button: {minHeight: 48, justifyContent: 'center', paddingVertical: 8, borderTopWidth: StyleSheet.hairlineWidth, borderColor: colors.subtle},
  label: {fontFamily: fonts.medium, color: colors.accent, fontSize: 16},
  disabled: {opacity: 0.5},
});
