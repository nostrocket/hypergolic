import {StyleSheet,Text,View} from 'react-native';
import type {OutboxPublicationPlan,OutboxDestinationSource} from '../outbox/publication-plan';
import { useShellStyles, type ShellPalette, type ShellFonts } from './theme';
function sourceLabel(source:OutboxDestinationSource):string {
  if(source.kind==='own')return 'Your write relays';
  if(source.kind==='network-fallback')return 'Your Network fallback';
  if(source.kind==='inbox')return `Required inbox for ${source.author}`;
  return 'Explicit destination';
}
/** Exact destinations are part of the one-time review. */
export function OutboxReview({plan}:{plan:OutboxPublicationPlan}){
  const { styles } = useShellStyles(createStyles);
 return <View style={styles.group} testID="outbox-approval-routing">
  <Text accessibilityRole="header" style={styles.heading}>Publication destinations</Text>
  {plan.destinations.map(row=><View key={row.relay} style={styles.destination}><Text selectable style={styles.mono}>{row.relay}</Text><Text style={styles.label}>{row.sources.map(sourceLabel).join(' · ')}</Text></View>)}
 </View>;
}
const createStyles = (colors: ShellPalette, fonts: ShellFonts) => StyleSheet.create({group:{gap:8},heading:{ fontFamily: fonts.strong,color:colors.text,fontSize:17,marginTop:12},destination: {gap: 4, paddingVertical: 10, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: colors.subtle}, label: {fontFamily: fonts.body, color: colors.muted, fontSize: 15, lineHeight: 22},mono:{ fontFamily: fonts.mono,color:colors.text,fontSize:12,lineHeight:19}});
