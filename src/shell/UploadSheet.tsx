import { reviewStyles } from './review-styles';
import { base64 } from '@scure/base';
import { TrustedBand } from './TrustedBand';
import { useMemo, useState } from 'react';
import { Image } from 'expo-image';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { ShellModal as Modal } from './ShellModal';
import { ShellPressable as Pressable } from './ShellPressable';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { UploadItem } from '../uploads/upload-service.ts';
import { formatNpub } from '../security/public-identity.ts';
import {snapshotEventId} from '../napplets/published-identity';
import { useShellStyles, type ShellPalette, type ShellFonts } from './theme';
interface Props {item: UploadItem | null; title: string; onApprove(id: string): void; onReject(id: string): void}
function preview(item: UploadItem): string | null {
  if (item.review.metadataPolicy !== 'photo-stripped' || item.review.mimeType !== 'image/png') return null;
  const bytes = item.copyPreview();
  if (!bytes) return null;
  try {
    return 'data:image/png;base64,' + base64.encode(bytes);
  } finally {bytes.fill(0);}
}
function inspection(item: UploadItem): string | null {
  const bytes = item.copyPreview(256); if (!bytes) return null;
  try {
    return Array.from(bytes.subarray(0, 256), byte => byte.toString(16).padStart(2, '0'))
      .reduce<string[]>((lines, pair, index) => {const row = Math.floor(index / 16); lines[row] = (lines[row] || '') + (index % 16 ? ' ' : '') + pair; return lines;}, []).join('\n');
  } finally {bytes.fill(0);}
}
function Review({item, title, onApprove, onReject}: Omit<Props, 'item'> & {item: UploadItem}) {
  const manifestEventId = snapshotEventId(item.origin.appId);
  const { styles } = useShellStyles(createStyles);
  const insets = useSafeAreaInsets(), [previewState, setPreviewState] = useState<'pending' | 'ready' | 'failed'>('pending');
  const uri = useMemo(() => item.previewReady ? preview(item) : null, [item]);
  const header = useMemo(() => item.previewReady && item.review.metadataPolicy === 'attachment-unchanged' ? inspection(item) : null, [item]);
  const canApprove = item.previewReady && (item.review.metadataPolicy === 'attachment-unchanged' ? header !== null : previewState === 'ready');
  return <Modal transparent animationType="none" visible onRequestClose={() => onReject(item.id)}>
    <View style={[styles.backdrop, {paddingLeft: insets.left, paddingRight: insets.right}]}><View testID="upload-sheet" accessibilityViewIsModal style={[styles.sheet, {paddingBottom: Math.max(16, insets.bottom)}]}>
      <TrustedBand label="Upload request" />
      <ScrollView contentContainerStyle={styles.content}>
        <Text accessibilityRole="header" style={styles.title}>Approve file upload</Text>
        <View style={styles.summary}>
          <Text style={styles.label}>Requesting napplet</Text><Text style={styles.text}>{title}</Text>
          <Text style={styles.label}>Selected identity</Text><Text testID="upload-review-identity" selectable style={styles.mono}>{formatNpub(item.review.identity)}</Text>
          <Text style={styles.label}>Upload to</Text>{item.destinationLabel && <Text style={styles.text}>{item.destinationLabel}</Text>}<Text testID="upload-review-destination" selectable style={styles.mono}>{item.review.destination}</Text>
        </View>
        {uri ? <Image testID="upload-preview" accessibilityLabel="Exact photo selected for upload" source={{uri}} contentFit="contain" cachePolicy="none" recyclingKey={item.id} style={styles.preview}
          onLoad={() => setPreviewState('ready')} onError={() => setPreviewState('failed')} /> : header !== null ? <View>
          <Text accessibilityRole="header" style={styles.label}>File inspection</Text>
          <Text style={styles.text}>First {Math.min(item.review.size, 256)} bytes in hexadecimal. The reviewed type, size and SHA-256 identify the complete unchanged attachment.</Text>
          <Text testID="upload-attachment-inspection" selectable style={styles.mono}>{header}</Text>
        </View> : <Text style={styles.text}>Preparing reviewed file…</Text>}
        {previewState === 'failed' && <Text accessibilityLiveRegion="polite" style={styles.error}>
          The photo preview could not be opened. Reject this upload and select the photo again.
        </Text>}
        <Text style={styles.text}>{item.filename || 'Selected file'}{'\n'}{item.review.mimeType} · {item.review.size.toLocaleString()} bytes</Text>
        {item.caption !== '' && <Text selectable style={styles.text}>Caption requested by napplet: {item.caption}</Text>}
        <Text style={styles.text}>{item.review.metadataPolicy === 'photo-stripped' ? 'Prepared PNG photo with no embedded personal metadata. Supported photos are converted to PNG when needed, without resizing. Displayed orientation and color are preserved.' : 'This attachment is unchanged. Embedded metadata may still be included.'}</Text>
        <Text style={styles.text}>{item.request.rail==='blossom-neighborhood'?'Approval saves this file for the selected destination and sends it to connected phones that accept files there.':'Approval sends this file using your selected identity. Cancelling after transfer starts may leave a copy on the server.'}</Text>
        {manifestEventId && <><Text style={styles.label}>Snapshot (kind 5129)</Text><Text selectable style={styles.mono}>{manifestEventId}</Text></>}
        <Text style={styles.label}>Publisher</Text><Text selectable style={styles.mono}>{item.origin.publisher === 'f'.repeat(64) && item.origin.appId === 'upload-lab' ? 'Unsigned bundled fixture' : formatNpub(item.origin.publisher)}</Text>
        <Text style={styles.label}>Reviewed SHA-256</Text><Text testID="upload-review-hash" selectable style={styles.mono}>{item.review.sha256}</Text>
      </ScrollView>
      <View style={styles.actions}>
        <Pressable testID="upload-approve" accessibilityRole="button" accessibilityState={{disabled: !canApprove}} disabled={!canApprove} onPress={() => onApprove(item.id)} style={styles.primary}><Text style={styles.primaryText}>Approve once</Text></Pressable>
        <Pressable testID="upload-reject" accessibilityRole="button" onPress={() => onReject(item.id)} style={styles.secondary}><Text style={styles.secondaryText}>Reject upload</Text></Pressable>
      </View>
    </View></View>
  </Modal>;
}
export function UploadSheet(props: Props) {return props.item ? <Review key={props.item.id} {...props} item={props.item} /> : null;}
const createStyles = (colors: ShellPalette, fonts: ShellFonts) => StyleSheet.create({
  ...reviewStyles(colors, fonts),
  content: { padding: 20, gap: 10 },
  error: { fontFamily: fonts.medium, color: colors.accessRequiredUnavailable, fontSize: 16 },
  preview: { width: '100%', height: 220, borderRadius: 16, backgroundColor: colors.background },
});
