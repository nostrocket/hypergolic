import { reviewStyles } from './review-styles';
import { LEGACY_MANIFEST_NOTICE, reviewedAccessDetails } from './launch-access-copy';

import { useRef } from 'react';
import { AccessibilityInfo, ScrollView, StyleSheet, Text, View, type TextInstance } from 'react-native';
import { ShellModal as Modal } from './ShellModal';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import type { NappletConsentReview } from '../napplets/first-open-consent';
import { ShellPressable as Pressable } from './ShellPressable';
import { TrustedBand } from './TrustedBand';
import { useShellStyles, type ShellPalette, type ShellFonts } from './theme';

export function DiscoveryAccessReview({ review, decide }: {
  review: NappletConsentReview | null; decide(accepted: boolean): void;
}) {
  const { styles } = useShellStyles(createStyles);
  const heading = useRef<TextInstance>(null);
  const details = review ? reviewedAccessDetails(review.domains, review.optionalDomains).join('\n\n') : '';
  return <Modal visible={review !== null} animationType="none" onRequestClose={() => decide(false)} onShow={() => {
    heading.current?.focus();
    if (heading.current) AccessibilityInfo.sendAccessibilityEvent(heading.current, 'focus');
  }}><SafeAreaProvider><SafeAreaView style={styles.screen}>
    {review && <><TrustedBand label="Catalog access" /><ScrollView contentContainerStyle={styles.content}>
      <Text ref={heading} accessibilityRole="header" style={styles.title}>Allow catalog access?</Text>
      <Text style={styles.text}>This verified catalog release needs your review before it can replace the current one.</Text>
      {review.metadata.legacyManifest && <Text style={styles.text}>{LEGACY_MANIFEST_NOTICE}</Text>}
      <Text style={styles.text}>Required access · {review.domains.join(', ') || 'none'}</Text>
      <Text style={styles.text}>Optional access · {review.optionalDomains.join(', ') || 'none'}</Text>
      {(review.domains.includes('keys') || review.optionalDomains.includes('keys')) &&
        <Text style={styles.text}>Keys lets this napplet use hardware shortcuts while it has focus.</Text>}
      {!!details && <Text style={styles.text}>{details}</Text>}
      {review.unsupportedDomains.length > 0 && <Text style={styles.text}>Required capabilities unavailable · {review.unsupportedDomains.join(', ')}</Text>}
      {review.unsupportedOptionalDomains.length > 0 && <Text style={styles.text}>Optional capabilities unavailable · {review.unsupportedOptionalDomains.join(', ')}</Text>}
      <View style={styles.summary}>
        <Text style={styles.label}>Publisher</Text><Text selectable style={styles.mono}>{review.publisher}</Text>
        <Text style={styles.label}>Catalog</Text><Text selectable style={styles.mono}>{review.appId}</Text>
        <Text style={styles.label}>Release</Text><Text selectable style={styles.mono}>{review.eventId}</Text>
      </View>
      <Pressable accessibilityRole="button" testID="discovery-access-accept" onPress={() => decide(true)} style={styles.primary}><Text style={styles.primaryText}>Allow and update</Text></Pressable>
      <Pressable accessibilityRole="button" testID="discovery-access-cancel" onPress={() => decide(false)} style={styles.secondary}><Text style={styles.secondaryText}>Keep current catalog</Text></Pressable>
    </ScrollView></>}
  </SafeAreaView></SafeAreaProvider></Modal>;
}
const createStyles = (colors: ShellPalette, fonts: ShellFonts) => StyleSheet.create({
  ...reviewStyles(colors, fonts),
  screen: { flex: 1, backgroundColor: colors.background },
  content: { padding: 20, gap: 14 },
});
