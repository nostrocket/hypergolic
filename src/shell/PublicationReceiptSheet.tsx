import { reviewStyles } from './review-styles';
import {useRef} from 'react';
import {AccessibilityInfo,ScrollView,StyleSheet,Text,View, type TextInstance } from 'react-native';
import { ShellModal as Modal } from './ShellModal';
import { ShellPressable as Pressable } from './ShellPressable';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import type {OutboxPublicationReceipt} from '../outbox/publication-receipt';
import type {RelayOutcome} from '../network/relay-service';
import { useShellStyles, type ShellPalette, type ShellFonts } from './theme';
function Group({title,id,rows}:{title:string;id:string;rows:readonly RelayOutcome[]}){
  const { styles } = useShellStyles(createStyles);
 return <View style={styles.group}><Text accessibilityRole="header" style={styles.heading}>{title}</Text><Text selectable style={styles.mono}>{id}</Text>
  {rows.map(row=><View key={row.relay} style={styles.result}><Text selectable style={styles.mono}>{row.relay}</Text><Text style={styles.text}>{row.status==='cancelled-before-send'?'Cancelled before send':row.status==='unknown'?'Unknown':row.status==='accepted'?'Accepted':'Rejected'}{row.reason?` · ${row.reason}`:''}</Text></View>)}
 </View>;
}
/** Primary and existing-list ACKs stay separate; acceptance does not prove recipient consumption. */
export function PublicationReceiptSheet({receipt,onDismiss}:{receipt:OutboxPublicationReceipt;onDismiss:()=>void}){
  const { styles } = useShellStyles(createStyles);
 const insets=useSafeAreaInsets(),heading=useRef<TextInstance>(null);
 return <Modal visible transparent animationType="none" onRequestClose={onDismiss} onShow={()=>{if(heading.current)AccessibilityInfo.sendAccessibilityEvent(heading.current,'focus');}}><View style={[styles.backdrop, {paddingLeft: insets.left, paddingRight: insets.right}]}><View accessibilityViewIsModal style={[styles.sheet,{paddingBottom:Math.max(16,insets.bottom)}]} testID="outbox-publication-receipts">
  <ScrollView contentContainerStyle={styles.scroll}><Text ref={heading} accessibilityRole="header" style={styles.title}>Publication results</Text><Text accessibilityLiveRegion="polite" style={styles.text}>{receipt.primary.ok?'Primary event accepted.':receipt.response.error}</Text>
   <Group title="Primary event" id={receipt.primary.event.id} rows={receipt.primary.outcomes}/>
   {receipt.ancillary&&<Group title="Existing relay list" id={receipt.ancillary.event.id} rows={receipt.ancillary.outcomes}/>}</ScrollView>
  <Pressable accessibilityRole="button" onPress={onDismiss} style={[styles.primary, styles.close]}><Text style={styles.primaryText}>Close results</Text></Pressable>
 </View></View></Modal>;
}
const createStyles = (colors: ShellPalette, fonts: ShellFonts) => StyleSheet.create({
  ...reviewStyles(colors, fonts),
  scroll: { padding: 20, gap: 16 },
  group: { gap: 8 },
  result: { paddingVertical: 10, gap: 4, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: colors.subtle },
  heading: { fontFamily: fonts.strong, fontSize: 19, color: colors.text },
  close: { marginHorizontal: 20 },
});
