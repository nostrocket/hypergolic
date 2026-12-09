import { reviewStyles } from './review-styles';
import {useReviewControl} from './useReviewControl';
import {useEffect,useSyncExternalStore,useRef} from 'react';
import {AppState,ScrollView,StyleSheet,Text,View,type ViewInstance} from 'react-native';
import {ShellModal} from './ShellModal';import {ShellPressable} from './ShellPressable';import {TrustedBand} from './TrustedBand';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import {useShellStyles,type ShellPalette,type ShellFonts} from './theme';
import {snapshotEventId} from '../napplets/published-identity';
import type {CvmService} from '../cvm/cvm-service';import type {ReviewSlot} from './review-slot';import type {Workspace} from './workspace';
const emptySubscribe=()=>()=>{},empty=()=>null;
const noCvm=Object.freeze({current:null,pendingSessionIds:Object.freeze([] as string[])}),emptyCvm=()=>noCvm;
export function useCvmPresentation(service:CvmService|undefined,slot:ReviewSlot|undefined){
  const snapshot=useSyncExternalStore(service?.subscribe??emptySubscribe,service?.getSnapshot??emptyCvm);
  const claim=useSyncExternalStore(slot?.subscribe??emptySubscribe,slot?.getSnapshot??empty);
  return{snapshot,shown:Boolean(snapshot.current&&(!slot||claim?.lane==='cvm'&&claim.item.id===snapshot.current.id))};
}
export function CvmReview({service,slot,workspace}:{service:CvmService;slot?:ReviewSlot;workspace?:Workspace}){
  const snapshot=useSyncExternalStore(service.subscribe,service.getSnapshot);
  const selected=useSyncExternalStore(slot?.subscribe??emptySubscribe,slot?.getSnapshot??empty);
  const item=snapshot.current,title=workspace?.sessions.find(row=>row.id===item?.origin.sessionId)?.title??'This napplet';
  const cancel=useRef<ViewInstance>(null),insets=useSafeAreaInsets(),{styles}=useShellStyles(style);
  useEffect(()=>{if(item&&slot&&!selected)slot.reserve('cvm',item);},[item,slot,selected]);
  useEffect(()=>()=>{if(item&&slot)slot.release('cvm',item.id);},[item,slot]);
  useEffect(()=>{const state=AppState.addEventListener('change',value=>{if(value!=='active')service.pause();});return()=>{state.remove();};},[service]);
  const shown=item&&(!slot||selected?.lane==='cvm'&&selected.item.id===item.id)?item:null;
  const control = useReviewControl(shown?.id ?? null);
  if(!shown)return null;
  const review=shown.review,method=review.message.method??'Send response';
  const manifestEventId=snapshotEventId(review.scope.appId);
  return <ShellModal key={shown.id} visible transparent animationType="none" onShow={()=>{control.onShow();cancel.current?.focus();}} onRequestClose={()=>service.decide(shown.id,false)}>
    <View style={[styles.backdrop,{paddingTop:insets.top,paddingLeft:insets.left,paddingRight:insets.right}]}>
      <View accessibilityViewIsModal testID="cvm-review" style={[styles.sheet, {paddingBottom: Math.max(insets.bottom, 16)}]}>
        <TrustedBand label="Provider request"/><ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
          <Text accessibilityRole="header" style={styles.title}>Send a provider request</Text>
          <Text style={styles.text}>{title} can keep this request running while you use another napplet. It stops when Hypergolic goes into the background, your account changes, or you close this napplet.</Text>
          <Text style={styles.text}>Time limit: {Math.ceil(review.options.timeoutMs / 1000)} seconds, including time spent on this review. Payments through Hypergolic are unavailable. Provider tools may have external effects.</Text>
          <View style={styles.summary}>
            <Text style={styles.label}>Requesting napplet</Text><Text selectable style={styles.text}>{title}</Text>
            <Text style={styles.label}>Operation</Text><Text style={styles.text}>{method}</Text>
          </View>
          {manifestEventId && <><Text style={styles.label}>Snapshot (kind 5129)</Text><Text selectable style={styles.mono}>{manifestEventId}</Text></>}
          <Text style={styles.label}>Publisher and exact version</Text><Text selectable style={styles.mono}>{review.scope.publisher}{'\n'}{review.scope.version}</Text>
          <Text style={styles.label}>Provider</Text><Text testID="cvm-review-provider" selectable style={styles.mono}>{review.server.pubkey}</Text>
          <Text style={styles.label}>Exact request</Text><Text testID="cvm-review-request" selectable style={styles.mono}>{JSON.stringify(review.message,null,2)}</Text>
          <Text style={styles.label}>Relay</Text><Text selectable style={styles.mono}>{review.server.relays?.join('\n')}</Text>
        </ScrollView>
        <View style={[styles.actions, styles.actionRow]}>
          <ShellPressable ref={cancel} testID="cvm-review-cancel" accessibilityRole="button" onPress={()=>service.decide(shown.id,false)} style={[styles.secondary, styles.half]}><Text style={styles.secondaryText}>Cancel</Text></ShellPressable>
          <ShellPressable disabled={!control.ready} testID="cvm-review-send" accessibilityRole="button" onPress={()=>service.decide(shown.id,true)} style={[styles.primary, styles.half]}><Text style={styles.primaryText}>{review.message.method?'Send request':'Send response'}</Text></ShellPressable>
        </View>
      </View>
    </View>
  </ShellModal>;
}
const style = (colors: ShellPalette, fonts: ShellFonts) => StyleSheet.create({
  ...reviewStyles(colors, fonts),
  content: { padding: 20, gap: 12 },
  actionRow: { flexDirection: 'row', flexWrap: 'wrap' },
  half: { flexGrow: 1, flexBasis: 135 },
});
